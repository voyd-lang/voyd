import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  analyze,
  bundledSources,
  parse,
  type Analysis,
  type Definition,
} from "@voyd-lang/sdk/analysis";
import {
  CodeActionKind,
  type CodeAction,
  type Diagnostic,
  TextEdit,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { moduleScope } from "./declarations.js";
import { isName } from "./navigation.js";
import {
  definitionFor,
  normalize,
  spanKey,
  toFilePath,
  type ProjectAnalysis,
} from "./project.js";

type ImportRequest = {
  analysis: ProjectAnalysis;
  documentUri: string;
  diagnostics: readonly Diagnostic[];
};

/** Resolution diagnostics can cover a parameter or even the entire function.
 * Check the binding at the original use, allowing other errors to remain. */
export function autoImportActions({
  analysis,
  documentUri,
  diagnostics,
}: ImportRequest): CodeAction[] {
  const file = toFilePath(documentUri);
  const doc = analysis.documents.get(file);
  if (!doc || !analysis.isEditable(file)) return [];
  const actions: CodeAction[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.source !== "voyd" || diagnostic.code !== "resolve") continue;
    const message = diagnosticMessage(diagnostic);
    const name =
      /^Unknown (?:type|function or method|name) ([\p{ID_Start}_][\p{ID_Continue}_]*)/u.exec(
        message,
      )?.[1];
    if (!name || !doc.getText(diagnostic.range).includes(name)) continue;
    const offset = doc.offsetAt(diagnostic.range.start);
    for (const { name: label, path, edit } of autoImports({
      analysis,
      file,
      offset,
      prefix: name,
    })) {
      if (label !== name) continue;
      if (!resolvesImport({ analysis, doc, diagnostic, name, edit })) continue;
      actions.push({
        title: "Import " + path,
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: { changes: { [documentUri]: [edit] } },
      });
    }
  }
  return actions;
}

const diagnosticMessage = ({ message }: Diagnostic) =>
  typeof message === "string" ? message : message.value;

function resolvesImport({
  analysis,
  doc,
  diagnostic,
  name,
  edit,
}: {
  analysis: ProjectAnalysis;
  doc: TextDocument;
  diagnostic: Diagnostic;
  name: string;
  edit: TextEdit;
}) {
  const file = toFilePath(doc.uri);
  const source = TextDocument.applyEdits(doc, [edit]);
  const candidate = analysis.withSources(new Map([[file, source]]));
  // The insertion precedes the diagnosed code, including when the
  // diagnostic starts at the first character of the file.
  const start = doc.offsetAt(diagnostic.range.start) + edit.newText.length;
  const end = doc.offsetAt(diagnostic.range.end) + edit.newText.length;
  const scope = moduleScope(candidate.modules[file], file, start);
  const targets = new Set(
    candidate.imports
      .filter((i) => i.scope === scope && i.name === name)
      .map((i) => spanKey(i.definition)),
  );
  // A namespace can bind successfully while the member is still missing.
  if (
    candidate.diagnostics.some(
      (d) =>
        d.span.file === file &&
        d.span.start === start &&
        d.message === diagnosticMessage(diagnostic),
    )
  )
    return false;
  return candidate.references.some(
    ({ span, definition }) =>
      span.file === file &&
      span.start >= start &&
      span.end <= end &&
      source.slice(span.start, span.end) === name &&
      targets.has(spanKey(definition)),
  );
}

type Candidate = { name: string; path: string; kind?: Definition["kind"] };

type ImportQuery = {
  analysis: ProjectAnalysis;
  file: string;
  offset: number;
  prefix: string;
};

export function* autoImports(query: ImportQuery) {
  const { analysis, file, offset, prefix } = query;
  const doc = analysis.documents.get(file);
  if (!doc || !analysis.isEditable(file)) return;
  const source = doc.getText();
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const mod = analysis.modules[file];
  const scope = moduleScope(mod, file, offset);
  const inline = scope && scope !== mod?.span;
  const indent = inline
    ? " ".repeat(doc.positionAt(scope.start).character + 2)
    : "";
  const start = inline
    ? source.indexOf("\n", scope.start) + 1
    : /^(?:(?:#!no_prelude|\/\/![^\r\n]*)\r?\n)*/.exec(source)![0].length;
  if (start > offset) return;
  const seen = new Set<string>();
  for (const item of candidates(query, indent.length / 2)) {
    if (!item.name.startsWith(prefix) || seen.has(item.path)) continue;
    seen.add(item.path);
    yield {
      ...item,
      edit: TextEdit.insert(
        doc.positionAt(start),
        indent + "use " + item.path + eol,
      ),
    };
  }
}

// The verified library never changes during the server's lifetime. Ask the
// SDK for public names (including re-exports) once, outside the live graph.
let library: Candidate[] | undefined;
function libraryExports() {
  const paths = Object.keys(bundledSources).filter(
    (key) => key.split("::").length === 2,
  );
  const index = analyze({
    source: paths.map((path) => "use " + path).join("\n"),
  });
  return paths.flatMap((path) => moduleExports(index, path, { path }));
}

function moduleExports(
  index: Pick<Analysis, "exports" | "modules">,
  module: string,
  { path, prefix = "" }: { path: string; prefix?: string },
): Candidate[] {
  const items: Candidate[] = [
    { name: path.split("::").at(-1)!, path, kind: "module" },
  ];
  for (const { name, definition } of index.exports[module] ?? []) {
    if (!name.startsWith(prefix)) continue;
    const kind = definitionFor(index, definition)?.kind;
    if (isName(name) && kind !== "derive" && kind !== "attribute")
      items.push({ name, path: path + "::" + name, kind });
  }
  return items;
}

function* candidates(
  { analysis, file, prefix }: ImportQuery,
  depth: number,
): Generator<Candidate> {
  yield* (library ??= libraryExports());
  const parents = depth + Number(path.basename(file) !== "pkg.voyd");
  const root = parents ? "super::".repeat(parents - 1) + "super" : "self";
  for (const sibling of modulesInDirectory(analysis, path.dirname(file))) {
    if (sibling.file === file) continue;
    const pathName = root + "::" + sibling.name;
    const module = analysis.modules[sibling.file];
    if (module) {
      yield* moduleExports(analysis, module.name, { path: pathName, prefix });
      continue;
    }
    const exports = siblingExports(analysis, sibling, prefix);
    if (!exports) continue;
    yield { name: sibling.name, path: pathName, kind: "module" };
    for (const item of exports)
      yield { ...item, path: pathName + "::" + item.name };
  }
}

export function localModuleNames(
  analysis: ProjectAnalysis,
  file: string,
  anchor: "src" | "self" | "super",
) {
  const directory = path.dirname(file);
  const manifest = path.basename(file) === "pkg.voyd";
  if (manifest && anchor === "super") return [];
  const root =
    anchor === "src"
      ? packageRoot(analysis, directory)
      : anchor === "self" && !manifest
        ? normalize(file.slice(0, -".voyd".length))
        : directory;
  return modulesInDirectory(analysis, root)
    .filter((m) => m.file !== file)
    .map((m) => m.name);
}

function packageRoot(analysis: ProjectAnalysis, directory: string) {
  for (
    let dir = directory;
    dir !== analysis.sourceRoot;
    dir = path.dirname(dir)
  ) {
    const manifest = normalize(path.join(dir, "pkg.voyd"));
    if (analysis.openDocuments.has(manifest) || existsSync(manifest))
      return dir;
    if (dir === path.dirname(dir)) break;
  }
  return analysis.sourceRoot;
}

function modulesInDirectory(analysis: ProjectAnalysis, dir: string) {
  const files = new Set<string>();
  for (const file of analysis.openDocuments.keys()) {
    const parent = path.dirname(file);
    if (
      parent === dir ||
      (path.basename(file) === "pkg.voyd" && path.dirname(parent) === dir)
    ) {
      files.add(file);
    }
  }
  try {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const target = normalize(path.join(dir, item.name));
      if (item.isFile()) files.add(target);
      if (item.isDirectory() && existsSync(target + "/pkg.voyd"))
        files.add(target + "/pkg.voyd");
    }
  } catch {
    // Unsaved files can precede their directory on disk.
  }
  // A file and a directory manifest with the same name are ambiguous.
  // Neither resolves successfully, so avoid suggesting either one.
  return [...files].flatMap((item) => {
    if (!item.endsWith(".voyd")) return [];
    const manifest = path.basename(item) === "pkg.voyd";
    if (manifest && path.dirname(item) === dir) return [];
    const name = manifest
      ? path.basename(path.dirname(item))
      : path.basename(item, ".voyd");
    if (!isName(name) || name === "pkg") return [];
    if (
      files.has(
        normalize(path.join(dir, name)) + (manifest ? ".voyd" : "/pkg.voyd"),
      )
    )
      return [];
    return [{ name, file: item }];
  });
}

// Unlinked files have no checked outline. Cache just their public names,
// comparing the actual overlay or disk text on each query. Bound retention
// across workspaces and avoid parsing unrelated files for specific prefixes.
type LocalExport = Pick<Candidate, "name" | "kind">;
const outlines = new Map<string, { source: string; items: LocalExport[] }>();
const localKinds: Readonly<Record<string, Definition["kind"]>> = {
  fn: "function",
  mod: "module",
  let: "constant",
  trait: "trait",
  type: "type",
  obj: "type",
  union: "type",
};

function siblingExports(
  analysis: ProjectAnalysis,
  { file, name }: { file: string; name: string },
  prefix: string,
) {
  try {
    const source = analysis.readSource(file);
    if (!source || (!source.includes(prefix) && !name.startsWith(prefix)))
      return;
    const cached = outlines.get(file);
    if (cached?.source === source) return cached.items;
    const items: LocalExport[] = [];
    for (const decl of parse({ file, source }).declarations) {
      if (decl.module !== "src" || !decl.visible || !isName(decl.name))
        continue;
      if (decl.kind === "fn" && decl.owner) continue;
      const kind = localKinds[decl.kind];
      if (kind || (decl.kind === "use" && decl.name !== "all"))
        items.push({ name: decl.name, kind });
    }
    if (outlines.size >= 256) outlines.delete(outlines.keys().next().value!);
    outlines.set(file, { source, items });
    return items;
  } catch {
    // An unrelated file with syntax errors cannot supply a valid import.
    return;
  }
}
