import { bundledSources } from "@voyd-lang/sdk/analysis";
import {
  CodeActionKind,
  DiagnosticSeverity,
  TextDocuments,
  TextDocumentSyncKind,
  type Connection,
  type Diagnostic,
  type TextDocumentPositionParams,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { codeActions } from "./code-actions.js";
import { completionsAtPosition } from "./completion.js";
import {
  definitionsAtPosition,
  typeDefinitionsAtPosition,
  hoverAtPosition,
  prepareRenameAtPosition,
  referencesAtPosition,
  renameAtPosition,
} from "./navigation.js";
import { documentSymbols } from "./outline.js";
import {
  isBundled,
  toFilePath,
  type Cursor,
  type ProjectAnalysis,
} from "./project.js";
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
      completionProvider: {
        triggerCharacters: [".", ":", "<", "/", "{", ",", "@"],
      },
      renameProvider: { prepareProvider: true },
      codeActionProvider: {
        codeActionKinds: [
          CodeActionKind.QuickFix,
          CodeActionKind.RefactorRewrite,
        ],
      },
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
  connection.onCodeAction((params) =>
    codeActions(workspace.project(params.textDocument.uri), params),
  );
  connection.onRequest("voyd/readLibrary", (uri: string) => {
    if (!uri.startsWith("voyd-library:")) return null;
    const file = toFilePath(uri);
    return isBundled(file) ? bundledSources[file] : null;
  });

  const { schedule, cancel } = diagnosticPublisher({
    connection,
    documents,
    workspace,
  });
  documents.onDidChangeContent(({ document }) => {
    workspace.update(document.uri, document.getText());
    schedule(document.uri);
  });
  documents.onDidClose(({ document }) => {
    workspace.close(document.uri);
    schedule();
  });
  connection.onDidChangeWatchedFiles(() => {
    workspace.invalidate();
    schedule();
  });
  connection.onShutdown(cancel);
  documents.listen(connection);
  connection.listen();
}

type Session = {
  connection: Connection;
  documents: TextDocuments<TextDocument>;
  workspace: Workspace;
};

function diagnosticPublisher({ connection, documents, workspace }: Session) {
  let previous = new Map<string, string>();
  let timer: NodeJS.Timeout | undefined;
  let continuation: NodeJS.Immediate | undefined;
  // A reopened document can restart at the same version before the close
  // debounce fires. The new client buffer still needs its initial report.
  documents.onDidOpen(({ document }) => previous.delete(document.uri));
  function cancel() {
    clearTimeout(timer);
    clearImmediate(continuation);
  }
  function schedule(active?: string) {
    cancel();
    // Coalesce a burst of edits, then check the active document first.
    timer = setTimeout(() => publish(active), 20);
  }
  function publish(active?: string) {
    const open = documents.keys();
    const queue = active
      ? [active, ...open.filter((uri) => uri !== active)]
      : open;
    const projects = new Set<ProjectAnalysis>();
    const pending = new Map<string, Map<string, Diagnostic>>();
    let index = 0;
    function check() {
      const start = performance.now();
      while (index < queue.length) {
        const uri = queue[index++]!;
        try {
          const project = workspace.project(uri);
          if (!projects.has(project)) {
            projects.add(project);
            for (const [file, diagnostics] of project.diagnosticsByUri)
              for (const diagnostic of diagnostics) add(file, diagnostic);
          }
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          connection.console.error(message);
          const start = { line: 0, character: 0 };
          add(uri, {
            range: { start, end: start },
            severity: DiagnosticSeverity.Error,
            source: "voyd",
            code: "workspace",
            message: "Unable to analyze project. " + message,
          });
        }
        // Let requests and newer revisions interrupt a long sweep. Never
        // publish a partial union of the open projects' diagnostics.
        if (index < queue.length && performance.now() - start >= 12) {
          continuation = setImmediate(check);
          return;
        }
      }
      send(open, pending);
    }
    function add(uri: string, diagnostic: Diagnostic) {
      let entries = pending.get(uri);
      if (!entries) pending.set(uri, (entries = new Map()));
      const { line, character } = diagnostic.range.start;
      const key = JSON.stringify([
        diagnostic.code,
        line,
        character,
        diagnostic.message,
      ]);
      if (!entries.has(key)) entries.set(key, diagnostic);
    }
    check();
  }
  function send(open: string[], pending: Map<string, Map<string, Diagnostic>>) {
    // Clear stale diagnostics on resolved dependencies and closed documents,
    // including files previously diagnosed through an open importer's graph.
    const uris = new Set([...previous.keys(), ...open, ...pending.keys()]);
    const sent = new Map<string, string>();
    for (const uri of uris) {
      const params = {
        uri,
        version: documents.get(uri)?.version,
        diagnostics: [...(pending.get(uri)?.values() ?? [])],
      };
      const value = JSON.stringify(params);
      if (previous.get(uri) !== value) void connection.sendDiagnostics(params);
      if (params.version !== undefined || params.diagnostics.length)
        sent.set(uri, value);
    }
    previous = sent;
  }
  return { schedule, cancel };
}
