import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { parse } from "@voyd-lang/sdk/analysis";
import {
  CodeActionKind,
  type CodeAction,
  type Diagnostic,
  type TextEdit,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { isName } from "./navigation.js";
import { normalize, toFilePath, type ProjectAnalysis } from "./project.js";

type ImportRequest = {
  analysis: ProjectAnalysis;
  documentUri: string;
  diagnostics: readonly Diagnostic[];
};

/** Suggest a local import only if the compiler accepts it and resolves the
 * missing name. A sibling's unexported declarations never become candidates. */
export function autoImportActions({
  analysis,
  documentUri,
  diagnostics,
}: ImportRequest): CodeAction[] {
  const file = toFilePath(documentUri);
  const doc = analysis.documents.get(file);
  if (!doc || !analysis.isEditable(file)) return [];
  const missing = diagnostics.flatMap((diagnostic) => {
    const message =
      typeof diagnostic.message === "string"
        ? diagnostic.message
        : diagnostic.message.value;
    if (
      diagnostic.source !== "voyd" ||
      !/unknown|not found|no matching|unresolved|cannot resolve/i.test(message)
    )
      return [];
    const name = /^[\p{ID_Start}_][\p{ID_Continue}_]*/u.exec(
      doc.getText(diagnostic.range),
    )?.[0];
    return name ? [{ name, diagnostic }] : [];
  });
  if (!missing.length) return [];
  const actions: CodeAction[] = [];
  for (const sibling of siblingModules(analysis, file)) {
    const names = exportedNames(analysis, sibling.file);
    for (const { name, diagnostic } of missing) {
      if (!names.has(name)) continue;
      const statement = "use " + sibling.path + "::" + name;
      const edit = insertImport(doc, statement);
      const source = TextDocument.applyEdits(doc, [edit]);
      const candidate = analysis.withSources(new Map([[file, source]]));
      if (
        !candidate.imports?.some(
          (i) => i.scope.file === file && i.name === name,
        )
      )
        continue;
      if (candidate.diagnostics.some((d) => d.severity === "error")) continue;
      actions.push({
        title: "Import " + sibling.path + "::" + name,
        kind: CodeActionKind.QuickFix,
        diagnostics: [diagnostic],
        edit: { changes: { [documentUri]: [edit] } },
      });
    }
  }
  return actions;
}

function insertImport(doc: TextDocument, statement: string): TextEdit {
  const source = doc.getText();
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const preamble = /^(?:(?:#!no_prelude|\/\/![^\r\n]*)\r?\n)*/.exec(source)![0];
  const start = doc.positionAt(preamble.length);
  return { range: { start, end: start }, newText: statement + eol };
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

function siblingModules(analysis: ProjectAnalysis, file: string) {
  const root = path.basename(file) === "pkg.voyd" ? "self" : "super";
  return modulesInDirectory(analysis, path.dirname(file))
    .filter((m) => m.file !== file)
    .map((m) => ({ file: m.file, path: root + "::" + m.name }));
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

function exportedNames(analysis: ProjectAnalysis, file: string): Set<string> {
  try {
    const source = analysis.readSource(file);
    if (!source) return new Set();
    const module = analysis.modules[file] ?? parse({ file, source });
    return new Set(
      module.declarations
        .filter(
          (decl) =>
            decl.visible &&
            decl.kind !== "impl" &&
            decl.kind !== "variant" &&
            decl.kind !== "requirement" &&
            (decl.kind !== "fn" || !("owner" in decl) || !decl.owner),
        )
        .map((decl) => decl.name),
    );
  } catch {
    // An unrelated file with syntax errors cannot supply a valid import.
    return new Set();
  }
}
