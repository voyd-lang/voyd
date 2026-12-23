import { bundledSources } from "@voyd-lang/compiler/analysis.js";
import {
  CodeActionKind,
  DiagnosticSeverity,
  TextDocuments,
  TextDocumentSyncKind,
  type Connection,
  type Diagnostic,
  type TextDocumentPositionParams,
} from "vscode-languageserver/lib/node/main.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { completionsAtPosition } from "./completion.js";
import { autoImportActions } from "./imports.js";
import {
  definitionsAtPosition,
  typeDefinitionsAtPosition,
  hoverAtPosition,
  prepareRenameAtPosition,
  referencesAtPosition,
  renameAtPosition,
} from "./navigation.js";
import { documentSymbols } from "./outline.js";
import { isBundled, toFilePath, type Cursor } from "./project.js";
import { Workspace } from "./workspace.js";

export function startServer(connection: Connection) {
  const workspace = new Workspace();
  const documents = new TextDocuments(TextDocument);
  const cursor = ({
    textDocument: { uri },
    position,
  }: TextDocumentPositionParams): Cursor => ({
    analysis: workspace.project(uri),
    uri,
    position,
  });

  connection.onInitialize(() => ({
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      definitionProvider: true,
      typeDefinitionProvider: true,
      referencesProvider: true,
      hoverProvider: true,
      documentSymbolProvider: true,
      completionProvider: { triggerCharacters: [".", ":", "<", "/"] },
      renameProvider: { prepareProvider: true },
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
    },
    serverInfo: { name: "Voyd" },
  }));

  connection.onDefinition((params) => definitionsAtPosition(cursor(params)));
  connection.onTypeDefinition((params) =>
    typeDefinitionsAtPosition(cursor(params)),
  );
  connection.onHover((params) => hoverAtPosition(cursor(params)));
  connection.onCompletion((params) =>
    completionsAtPosition({
      ...cursor(params),
      triggerCharacter: params.context?.triggerCharacter,
    }),
  );
  connection.onReferences((params) =>
    referencesAtPosition({
      ...cursor(params),
      includeDeclaration: params.context.includeDeclaration,
    }),
  );
  connection.onPrepareRename((params) =>
    prepareRenameAtPosition(cursor(params)),
  );
  connection.onRenameRequest((params) =>
    renameAtPosition({ ...cursor(params), newName: params.newName }),
  );
  connection.onDocumentSymbol(({ textDocument: { uri } }) =>
    documentSymbols(workspace.project(uri), uri),
  );
  connection.onCodeAction(({ textDocument: { uri }, context }) => {
    if (context.only && !context.only.includes(CodeActionKind.QuickFix))
      return [];
    return autoImportActions({
      analysis: workspace.project(uri),
      documentUri: uri,
      diagnostics: context.diagnostics,
    });
  });
  connection.onRequest("voyd/readLibrary", (uri: string) => {
    if (!uri.startsWith("voyd-library:")) return null;
    const file = toFilePath(uri);
    return isBundled(file) ? bundledSources[file] : null;
  });

  const publish = diagnosticPublisher({ connection, documents, workspace });
  let timer: NodeJS.Timeout | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(publish, 80);
  };
  documents.onDidChangeContent(({ document }) => {
    workspace.update(document.uri, document.getText());
    schedule();
  });
  documents.onDidClose(({ document }) => {
    workspace.close(document.uri);
    schedule();
  });
  connection.onDidChangeWatchedFiles(() => {
    workspace.invalidate();
    schedule();
  });
  connection.onShutdown(() => clearTimeout(timer));
  documents.listen(connection);
  connection.listen();
}

type Session = {
  connection: Connection;
  documents: TextDocuments<TextDocument>;
  workspace: Workspace;
};

function diagnosticPublisher({ connection, documents, workspace }: Session) {
  let previous = new Set<string>();
  return () => {
    const pending = new Map<string, Diagnostic[]>();
    const projects = new Set(
      documents.keys().flatMap((uri) => {
        try {
          return [workspace.project(uri)];
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          connection.console.error(message);
          const start = { line: 0, character: 0 };
          pending.set(uri, [
            {
              range: { start, end: start },
              severity: DiagnosticSeverity.Error,
              source: "voyd",
              code: "workspace",
              message: "Unable to analyze project. " + message,
            },
          ]);
          return [];
        }
      }),
    );
    for (const project of projects) {
      for (const [uri, diagnostics] of project.diagnosticsByUri) {
        const entries = pending.get(uri) ?? [];
        for (const diagnostic of diagnostics) {
          if (!entries.some((item) => equivalent(item, diagnostic)))
            entries.push(diagnostic);
        }
        pending.set(uri, entries);
      }
    }
    // Clear stale diagnostics on resolved dependencies and closed documents,
    // including files previously diagnosed through an open importer's graph.
    const uris = new Set([...previous, ...documents.keys(), ...pending.keys()]);
    for (const uri of uris) {
      void connection.sendDiagnostics({
        uri,
        version: documents.get(uri)?.version,
        diagnostics: pending.get(uri) ?? [],
      });
    }
    previous = new Set([...documents.keys(), ...pending.keys()]);
  };
}

const equivalent = (a: Diagnostic, b: Diagnostic) =>
  a.code === b.code &&
  a.message === b.message &&
  a.range.start.line === b.range.start.line &&
  a.range.start.character === b.range.start.character;
