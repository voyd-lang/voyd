import path from "node:path";
import {
  bundledSources,
  createAnalysisSession,
  type Analysis,
  type AnalysisOptions,
  type AnalysisSession,
  type Definition,
  type Module,
  type Span,
} from "@voyd-lang/sdk/analysis";
import {
  createPackageResolver,
  createSourceReader,
  detectSrcRootForPath,
  packageNames,
} from "@voyd-lang/lib/resolve-package.js";
import {
  DiagnosticSeverity,
  type Diagnostic,
  type Position,
  type Range,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";

export type ProjectOptions = {
  entryPath: string;
  openDocuments?: ReadonlyMap<string, string>;
  roots?: { src?: string; pkgDirs?: readonly string[] };
  session?: AnalysisSession;
  memberAt?: AnalysisOptions["memberAt"];
};

export type ProjectAnalysis = Pick<
  Analysis,
  | "definitions"
  | "references"
  | "inferredEffects"
  | "effectAdditions"
  | "members"
  | "imports"
  | "markup"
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
  packageNames: (prefix: string) => string[];
  isEditable: (file: string) => boolean;
  withSources: (
    updates: ReadonlyMap<string, string>,
    memberAt?: AnalysisOptions["memberAt"],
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
  const openDocuments = new Map<string, string>();
  for (const [file, text] of options.openDocuments ?? [])
    openDocuments.set(normalize(file), text);
  return analyzeEntry({ ...options, openDocuments }, {});
}

type Probe =
  | { file: string; source: string | undefined }
  | { name: string; directory: string | undefined };

type Snapshot = {
  probes: Probe[];
  memberAt?: ProjectOptions["memberAt"];
  analysis: Analysis;
  documents: ProjectAnalysis["documents"];
  diagnosticsByUri: ProjectAnalysis["diagnosticsByUri"];
};

/** One cache per entry, with a fixed source root and package search path.
 * Speculative edits can prime the next check but never replace the live view. */
export type EntryCache = {
  current?: Snapshot;
  preview?: Snapshot;
  session?: () => AnalysisSession;
};

export function analyzeEntry(
  options: ProjectOptions & { openDocuments: ReadonlyMap<string, string> },
  cache: EntryCache,
): ProjectAnalysis {
  const entryPath = normalize(options.entryPath);
  const sourceRoot = normalize(
    options.roots?.src ?? detectSrcRootForPath(entryPath),
  );
  const { openDocuments } = options;
  let session = options.session;
  const acquire =
    cache.session ?? (() => (session ??= createAnalysisSession()));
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
  const directory = (name: string) => {
    const dir = resolvePackage(name);
    if (dir) packages.push(dir);
    return dir;
  };
  // Replay positive and negative probes in order. Stop at the first changed
  // input, before following any of the old graph's downstream imports.
  function matches(snapshot?: Snapshot): snapshot is Snapshot {
    if (
      !snapshot ||
      snapshot.memberAt?.file !== options.memberAt?.file ||
      snapshot.memberAt?.start !== options.memberAt?.start
    )
      return false;
    // A changed overlay is enough to reject this snapshot. Avoid rereading
    // all preceding files from disk just to find the unsaved edit.
    for (const probe of snapshot.probes)
      if (
        "file" in probe &&
        openDocuments.has(probe.file) &&
        openDocuments.get(probe.file) !== probe.source
      )
        return false;
    packages.length = 0;
    return snapshot.probes.every((probe) =>
      "file" in probe
        ? readSource(probe.file) === probe.source
        : directory(probe.name) === probe.directory,
    );
  }
  function check(): Snapshot {
    packages.length = 0;
    const probes: Probe[] = [];
    const sources = new Map<string, string>();
    const analysis = acquire().analyze({
      entryPath,
      sourceRoot,
      readFile(file) {
        const source = readSource(file);
        probes.push({ file, source });
        if (source !== undefined) sources.set(file, source);
        return source;
      },
      resolvePackage(name) {
        const dir = directory(name);
        probes.push({ name, directory: dir });
        return dir;
      },
      memberAt: options.memberAt,
      includeTests: true,
    });
    const documents = projectDocuments(analysis.modules, sources);
    return {
      probes,
      memberAt: options.memberAt && { ...options.memberAt },
      analysis,
      documents,
      diagnosticsByUri: projectDiagnostics(analysis.diagnostics, documents),
    };
  }
  const snapshot = matches(cache.current)
    ? cache.current
    : matches(cache.preview)
      ? cache.preview
      : check();
  cache.current = snapshot;
  cache.preview = undefined;
  const { documents, diagnosticsByUri } = snapshot;
  const {
    definitions,
    references,
    inferredEffects,
    effectAdditions,
    members,
    imports,
    markup,
    exports,
    modules,
    diagnostics,
  } = snapshot.analysis;
  let byDeclaration: ReadonlyMap<string, Definition> | undefined;
  return {
    entryPath,
    sourceRoot,
    openDocuments,
    documents,
    readSource,
    packageNames: (prefix) =>
      packageNames({ sourceRoot, pkgDirs: options.roots?.pkgDirs, prefix }),
    definitions,
    references,
    inferredEffects,
    effectAdditions,
    members,
    imports,
    markup,
    exports,
    modules,
    diagnostics,
    get byDeclaration() {
      return (byDeclaration ??= declarationIndex(modules));
    },
    diagnosticsByUri,
    isEditable: (file) =>
      file.startsWith(sourceRoot + "/") && !packageRoot(file),
    withSources: (updates, memberAt) => {
      const preview: EntryCache = {
        current: cache.preview,
        session: acquire,
      };
      const next = analyzeEntry(
        {
          ...options,
          memberAt,
          openDocuments: updates.size
            ? new Map([...openDocuments, ...updates])
            : openDocuments,
        },
        preview,
      );
      cache.preview = preview.current;
      return next;
    },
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

// Build token lookups only for files visited by a query. The editor
// can reuse the exact same immutable module after a change elsewhere.
const indexes = new WeakMap<Module, ReadonlyMap<string, Definition>>();

export function definitionFor(analysis: Pick<Analysis, "modules">, span: Span) {
  const module = analysis.modules[span.file];
  return module && fileIndex(module).get(spanKey(span));
}

function fileIndex(mod: Module) {
  const cached = indexes.get(mod);
  if (cached) return cached;
  const byDeclaration = new Map<string, Definition>();
  for (const definition of mod.definitions)
    byDeclaration.set(spanKey(definition.span), definition);
  const file = mod.span.file;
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
  indexes.set(mod, byDeclaration);
  return byDeclaration;
}

function declarationIndex(modules: Analysis["modules"]) {
  const index = new Map<string, Definition>();
  for (const mod of Object.values(modules))
    for (const [key, definition] of fileIndex(mod)) index.set(key, definition);
  return index;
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

export const spanKey = (span: Span & { generated?: string }) =>
  [span.file, span.start, span.end, span.generated ?? ""].join("\0");

export const covers = (span: Span, file: string, offset: number) =>
  span.file === file && span.start <= offset && offset <= span.end;

// A reused module belongs to the same immutable source snapshot.
// Its lifetime also bounds the cache of UTF-16 line offsets.
const snapshots = new WeakMap<Module, TextDocument>();

function document(file: string, source: string, module?: Module): TextDocument {
  const cached = module && snapshots.get(module);
  if (cached) return cached;
  const doc = TextDocument.create(toFileUri(file), "voyd", 0, source);
  if (module) snapshots.set(module, doc);
  return doc;
}
