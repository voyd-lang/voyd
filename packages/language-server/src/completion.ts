import {
  bundledSources,
  type Definition,
  type Module,
  type Span,
} from "@voyd-lang/compiler/analysis.js";
import {
  CompletionItemKind as Kind,
  type CompletionItem,
} from "vscode-languageserver/lib/node/main.js";
import { localModuleNames } from "./imports.js";
import { covers, spanKey, toFilePath, type Cursor, type ProjectAnalysis } from "./project.js";

type Binding = { name: string; definition: Definition; module?: string };
type Context = {
  analysis: ProjectAnalysis;
  file: string;
  offset: number;
  receiver?: string;
  operator?: string;
  prefix: string;
};

export function completionsAtPosition(cursor: Cursor): CompletionItem[] {
  const context = completionContext(cursor);
  if (!context) return [];
  const { receiver, operator, prefix } = context;
  const names = visibleBindings(context);
  const candidates = receiver
    ? memberBindings(context, names).map(completion)
    : [...names.map(completion), ...keywords.map(keyword)];
  if (operator === ".") candidates.push(keyword("match"));
  if (operator === "::" && (receiver === "src" || receiver === "self" || receiver === "super")) {
    for (const label of localModuleNames(context.analysis, context.file, receiver)) {
      candidates.push({ label, kind: Kind.Module });
    }
  }
  if (operator === "::" && (receiver === "std" || receiver === "pkg")) {
    const namespace = receiver + "::";
    for (const key of Object.keys(bundledSources)) {
      if (key.startsWith(namespace)) {
        candidates.push({ label: key.slice(namespace.length).split("::")[0]!, kind: Kind.Module });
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

function completionContext({ analysis, uri, position }: Cursor): Context | undefined {
  const file = toFilePath(uri);
  const doc = analysis.documents.get(file);
  if (!doc) return;
  const source = doc.getText();
  const offset = doc.offsetAt(position);
  const before = source.slice(0, offset);
  const line = before.slice(before.lastIndexOf("\n") + 1);
  if (line.trimStart().startsWith("//")) return;
  const suffix = /(?<![\p{ID_Continue}_])[\p{ID_Continue}_]+$/u.exec(line)?.[0] ?? "";
  const head = line.slice(0, line.length - suffix.length);
  const qualified =
    /(?<![\p{ID_Continue}_])([\p{ID_Start}_][\p{ID_Continue}_]*)(?:<[^<>]*>)?(?:\([^()]*\))?(\?\.|::|\.)$/u.exec(
      head,
    );
  const receiver = qualified?.[1];
  const operator = qualified?.[2];
  const start = offset - suffix.length - (operator?.length ?? 0);
  // A trailing dot, "::" or empty indented body prevents parsing. Ask the
  // same compiler about the prefix that precedes the incomplete expression.
  // No recovered project enters the workspace cache or diagnostic stream.
  const parseError =
    !analysis.modules[file] &&
    analysis.diagnostics.some((item) => item.phase === "parse" && item.span.file === file);
  if (parseError || /^ +$/.test(line)) {
    const end = offset + /^[\p{ID_Continue}_]*/u.exec(source.slice(offset))![0].length;
    const repaired = source.slice(0, start) + (operator ? "" : "void") + source.slice(end);
    analysis = analysis.withSources(new Map([[file, repaired]]));
  }
  return { analysis, file, offset: start, receiver, operator, prefix: suffix };
}

function visibleBindings({ analysis, file, offset }: Context): Binding[] {
  const local = analysis.definitions
    .filter(
      (d) =>
        !d.owner &&
        covers(d.scope, file, offset) &&
        ((d.kind !== "variable" && d.kind !== "parameter") || d.span.end <= offset),
    )
    .sort((a, b) => b.scope.start - a.scope.start || b.span.start - a.span.start)
    .map((definition) => ({ name: definition.name, definition }));
  const imported = (analysis.imports ?? []).flatMap((item) => {
    if (!covers(item.scope, file, offset)) return [];
    const definition = analysis.byDeclaration.get(spanKey(item.definition));
    return definition ? [{ name: item.name, definition, module: item.module }] : [];
  });
  return [...local, ...imported];
}

function memberBindings(context: Context, names: Binding[]): Binding[] {
  const { analysis, file, receiver, operator } = context;
  const binding = names.find((item) => item.name === receiver);
  if (!binding) return [];
  const subject = binding.definition;
  const qualified = operator === "::";
  if (subject.kind === "module") return qualified ? moduleMembers(analysis, binding) : [];
  const owner = qualified ? subject.name : ownerName(subject.type, operator);
  if (!owner) return [];
  // A selected import can rename a type, but its member names and source
  // identity still refer to the declaration in the original module.
  const type = qualified
    ? subject
    : names.find((item) => item.definition.kind === "type" && item.definition.name === owner)
        ?.definition;
  const members = analysis.definitions.filter((item) => {
    if (!item.owner || item.owner !== owner) return false;
    if (item.span.file !== file && !item.exported) return false;
    if (type && item.span.file !== type.span.file && item.kind !== "method") return false;
    if (!qualified) return item.kind === "field" || (item.kind === "method" && !item.static);
    if (item.kind === "type") return true;
    return item.kind === "method" && (subject.kind === "trait" ? !item.static : item.static);
  });
  return members.map((definition) => ({ name: definition.name, definition }));
}

function moduleMembers(analysis: ProjectAnalysis, binding: Binding): Binding[] {
  if (binding.module) {
    // Re-exported declarations can live in an entirely different source
    // file. The compiler's export list determines the names in scope here.
    return (analysis.exports?.[binding.module] ?? []).flatMap(
      ({ name, definition: span, module }) => {
        const definition = exportedDeclaration(analysis, span);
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
    definition.exported && !definition.owner && spanKey(definition.scope) === spanKey(decl.span)
      ? [{ name: definition.name, definition }]
      : [],
  );
}

// The documentation export list points at whole declarations. Resolve just
// the modules being completed, including nested declarations in inline modules.
const exportNames = new WeakMap<Module, Map<string, Span>>();

function exportedDeclaration(analysis: ProjectAnalysis, span: Span) {
  const ast = analysis.modules[span.file];
  if (!ast) return;
  let index = exportNames.get(ast);
  if (!index) {
    index = new Map();
    const visit = (decl: Module["declarations"][number]) => {
      if (decl.kind === "use" || decl.kind === "impl") return;
      index!.set(spanKey(decl.span), decl.nameSpan ?? decl.span);
      if (decl.kind === "mod") decl.declarations.forEach(visit);
    };
    ast.declarations.forEach(visit);
    exportNames.set(ast, index);
  }
  return analysis.byDeclaration.get(spanKey(index.get(spanKey(span)) ?? span));
}

function ownerName(type?: string, operator?: string): string | undefined {
  if (!type) return;
  // Display types may expand the transparent Optional alias.
  const inner =
    operator === "?." ? /^(?:Optional|(?:None\|)?Some)<(.+)>(?:\|None)?$/.exec(type)?.[1] : type;
  return inner?.split("<")[0];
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
  label: name,
  kind: definition.owner && definition.kind === "type" ? Kind.EnumMember : kinds[definition.kind],
  detail: definition.signature,
  documentation: definition.doc ? { kind: "markdown", value: definition.doc } : undefined,
});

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
const keyword = (label: string): CompletionItem => ({ label, kind: Kind.Keyword });
