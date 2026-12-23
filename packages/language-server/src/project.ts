import path from "node:path";
import {
  analyze,
  bundledSources,
  type Analysis,
  type CompileOptions,
  type Definition,
  type Module,
  type Span,
} from "@voyd-lang/compiler/analysis.js";
import {
  createPackageResolver,
  createSourceReader,
  detectSrcRootForPath,
} from "@voyd-lang/lib/resolve-package.js";
import {
  DiagnosticSeverity,
  type Diagnostic,
  type Position,
  type Range,
} from "vscode-languageserver/lib/node/main.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";

export type ProjectOptions = {
  entryPath: string;
  openDocuments?: ReadonlyMap<string, string>;
  roots?: { src?: string; pkgDirs?: readonly string[] };
  parseCache?: CompileOptions["parseCache"];
  memberAt?: CompileOptions["memberAt"];
};

export type ProjectAnalysis = Pick<
  Analysis,
  | "definitions"
  | "references"
  | "members"
  | "imports"
  | "exports"
  | "modules"
  | "diagnostics"
> & {
  entryPath: string;
  sourceRoot: string;
  documents: ReadonlyMap<string, TextDocument>;
  diagnosticsByUri: ReadonlyMap<string, Diagnostic[]>;
  byDeclaration: ReadonlyMap<string, Definition>;
  openDocuments: ReadonlyMap<string, string>;
  readSource: (file: string) => string | undefined;
  isEditable: (file: string) => boolean;
  withSources: (
    updates: ReadonlyMap<string, string>,
    memberAt?: CompileOptions["memberAt"],
  ) => ProjectAnalysis;
};

export type Cursor = {
  analysis: ProjectAnalysis;
  uri: string;
  position: Position;
};

/** Capture the files the compiler actually read. Converting every offset against
 * this snapshot keeps locations correct after an unsaved edit in another file. */
export function analyzeProject(options: ProjectOptions): ProjectAnalysis {
  const entryPath = normalize(options.entryPath);
  const sourceRoot = normalize(
    options.roots?.src ?? detectSrcRootForPath(entryPath),
  );
  const openDocuments = new Map(
    Array.from(options.openDocuments ?? [], ([file, text]) => [
      normalize(file),
      text,
    ]),
  );
  const packages: string[] = [];
  const resolvePackage = createPackageResolver({
    sourceRoot,
    pkgDirs: options.roots?.pkgDirs,
  });
  const read = createSourceReader(sourceRoot);
  const packageRoot = (file: string) =>
    packages.find((dir) => file.startsWith(dir + "/"));
  const readSource = (file: string) =>
    openDocuments.get(file) ?? read(file, packageRoot(file));
  const sources = new Map<string, string>();
  const readFile = (file: string) => {
    const source = readSource(file);
    if (source !== undefined) sources.set(file, source);
    return source;
  };
  const {
    definitions,
    references,
    members,
    imports,
    exports,
    modules,
    diagnostics,
  } = analyze({
    entryPath,
    sourceRoot,
    readFile,
    resolvePackage(name) {
      const dir = resolvePackage(name);
      if (dir) packages.push(dir);
      return dir;
    },
    parseCache: options.parseCache,
    memberAt: options.memberAt,
    includeTests: true,
  });
  const documents = projectDocuments(modules, sources);
  return {
    entryPath,
    sourceRoot,
    openDocuments,
    documents,
    readSource,
    definitions,
    references,
    members,
    imports,
    exports,
    modules,
    diagnostics,
    byDeclaration: declarationIndex(definitions, modules),
    diagnosticsByUri: projectDiagnostics(diagnostics, documents),
    isEditable: (file) =>
      file.startsWith(sourceRoot + "/") && !packageRoot(file),
    withSources: (updates, memberAt) =>
      analyzeProject({
        ...options,
        memberAt,
        openDocuments: new Map([...openDocuments, ...updates]),
      }),
  };
}

function projectDocuments(
  modules: Analysis["modules"],
  sources: Map<string, string>,
) {
  const documents = new Map<string, TextDocument>();
  for (const file of Object.keys(modules)) {
    if (isBundled(file)) sources.set(file, bundledSources[file]);
  }
  for (const [file, source] of sources) {
    documents.set(file, document(file, source, modules[file]));
  }
  return documents;
}

function declarationIndex(
  definitions: Definition[],
  modules: Analysis["modules"],
) {
  const byDeclaration = new Map<string, Definition>();
  for (const definition of definitions)
    byDeclaration.set(spanKey(definition.span), definition);
  for (const [file, mod] of Object.entries(modules)) {
    // File modules are anchored at offset zero, without a declaration token.
    const span = { file, start: 0, end: 0 };
    const leaf = file.split(/::|\//).at(-1)!;
    const name =
      leaf === "pkg.voyd"
        ? path.basename(path.dirname(file))
        : leaf.replace(/\.voyd$/, "");
    byDeclaration.set(spanKey(span), {
      name,
      span,
      kind: "module",
      scope: mod.span,
      signature: "mod " + name,
      doc: mod.doc,
    });
  }
  return byDeclaration;
}

function projectDiagnostics(
  diagnostics: Analysis["diagnostics"],
  documents: ProjectAnalysis["documents"],
) {
  const diagnosticsByUri = new Map<string, Diagnostic[]>();
  for (const diagnostic of diagnostics) {
    const doc = documents.get(diagnostic.span.file);
    if (!doc) continue;
    const items = diagnosticsByUri.get(doc.uri) ?? [];
    items.push({
      source: "voyd",
      code: diagnostic.code,
      message: diagnostic.message,
      range: toRange(doc, diagnostic.span),
      severity:
        diagnostic.severity === "error"
          ? DiagnosticSeverity.Error
          : DiagnosticSeverity.Warning,
    });
    diagnosticsByUri.set(doc.uri, items);
  }
  return diagnosticsByUri;
}

export const normalize = (file: string) =>
  path.resolve(file).replaceAll("\\", "/");

export const isBundled = (file: string) => Object.hasOwn(bundledSources, file);

export const toFileUri = (file: string) =>
  isBundled(file)
    ? URI.from({
        scheme: "voyd-library",
        path: "/" + file.replaceAll("::", "/") + ".voyd",
      }).toString()
    : URI.file(normalize(file)).toString();

export const toFilePath = (uri: string) => {
  const parsed = URI.parse(uri);
  if (parsed.scheme === "voyd-library") {
    return parsed.path
      .slice(1)
      .replace(/\.voyd$/, "")
      .replaceAll("/", "::");
  }
  return normalize(parsed.fsPath);
};

export const toRange = (doc: TextDocument, span: Span): Range => ({
  start: doc.positionAt(span.start),
  end: doc.positionAt(span.end),
});

export const spanKey = (span: Span) =>
  [span.file, span.start, span.end].join("\0");

export const covers = (span: Span, file: string, offset: number) =>
  span.file === file && span.start <= offset && offset <= span.end;

// The compiler reuses a parsed module only for byte-identical content.
// Its lifetime also bounds the cache of UTF-16 line offsets.
const snapshots = new WeakMap<Module, TextDocument>();

function document(file: string, source: string, module?: Module): TextDocument {
  const cached = module && snapshots.get(module);
  if (cached) return cached;
  const doc = TextDocument.create(toFileUri(file), "voyd", 0, source);
  if (module) snapshots.set(module, doc);
  return doc;
}
