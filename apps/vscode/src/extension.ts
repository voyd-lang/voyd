import * as vscode from "vscode";
import { LanguageClient, TransportKind } from "vscode-languageclient/node";
import { registerPaste } from "./paste";

let client: LanguageClient | undefined;

export async function activate(context: vscode.ExtensionContext) {
  registerPaste(context);
  if (vscode.workspace.isTrusted) return startServer(context);
  const listener = vscode.workspace.onDidGrantWorkspaceTrust(async () => {
    listener.dispose();
    await startServer(context);
  });
  context.subscriptions.push(listener);
}

async function startServer(context: vscode.ExtensionContext) {
  const module = context.asAbsolutePath("dist/server.js");
  const fileEvents = ["**/*.voyd", "**/package.json"].map((pattern) =>
    vscode.workspace.createFileSystemWatcher(pattern),
  );
  context.subscriptions.push(...fileEvents);

  const server = { module, transport: TransportKind.ipc };
  client = new LanguageClient(
    "voyd-language-server",
    "Voyd",
    {
      run: server,
      debug: { ...server, options: { execArgv: ["--inspect=6009"] } },
    },
    {
      documentSelector: [{ scheme: "file", language: "voyd" }],
      synchronize: { fileEvents },
    },
  );
  context.subscriptions.push(client);
  const serverClient = client;
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider("voyd-library", {
      provideTextDocumentContent: async (uri) => {
        const text = await serverClient.sendRequest<string | null>(
          "voyd/readLibrary",
          uri.toString(),
        );
        return text ?? undefined;
      },
    }),
  );
  await client.start();
}

export async function deactivate() {
  await client?.stop();
  client = undefined;
}
