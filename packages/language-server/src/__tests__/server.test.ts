import { fork, spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { it, expect } from "vitest";
import { TextDocument } from "vscode-languageserver-textdocument";
import { staticFiles } from "../../../../apps/cli/src/static-template.js";
import {
  createProtocolConnection,
  IPCMessageReader,
  IPCMessageWriter,
  type ProtocolConnection,
  type PublishDiagnosticsParams,
} from "vscode-languageserver/node";

// The same client exercises the source server and both packaged entry points.
it("publishes versioned diagnostics, clears them on an incremental edit and answers navigation requests", async () => {
  const { child, client } = launch();
  const closed = once(child, "exit");
  const uri = "file:///voyd-editor-smoke/src/main.voyd";
  const text =
    "pub fn main() -> i32\n  let total: i32 = false\n  total\nfn other() -> bool = 1";
  try {
    const { initialized, first } = await openDocument(client, uri, text);
    expect(initialized).toMatchObject({
      capabilities: {
        codeActionProvider: {
          codeActionKinds: ["quickfix", "refactor.rewrite"],
        },
      },
    });
    expect(first).toMatchObject({
      uri,
      version: 1,
      diagnostics: [
        {
          message: expect.stringContaining("i32"),
          range: { start: { line: 1 } },
        },
        {
          message: expect.stringContaining("bool"),
          range: { start: { line: 3 } },
        },
      ],
    });
    const updated = diagnostics(client);
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 2 },
      contentChanges: [
        { range: first.diagnostics[1]!.range, text: "true" },
        { range: first.diagnostics[0]!.range, text: "7" },
      ],
    });
    expect(await updated).toMatchObject({ uri, version: 2, diagnostics: [] });
    const cursor = {
      textDocument: { uri },
      position: { line: 2, character: 4 },
    };
    expect(
      await client.sendRequest("textDocument/hover", cursor),
    ).toMatchObject({
      contents: { value: expect.stringContaining("total: i32") },
    });
    expect(
      await client.sendRequest("textDocument/definition", cursor),
    ).toMatchObject([{ uri, range: { start: { line: 1, character: 6 } } }]);
    const operation =
      "trait Clock\n  fn now(self) -> i64\nfn tick(): (Clock) -> i64\n  Clock::now()";
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 3 },
      contentChanges: [{ text: operation }],
    });
    const call = {
      textDocument: { uri },
      position: { line: 3, character: 10 },
    };
    expect(await client.sendRequest("textDocument/hover", call)).toMatchObject({
      contents: { value: expect.stringContaining("fn now(self) -> i64") },
    });
    expect(
      await client.sendRequest("textDocument/definition", call),
    ).toMatchObject([
      {
        uri,
        range: {
          start: { line: 1, character: 5 },
          end: { line: 1, character: 8 },
        },
      },
    ]);
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 4 },
      contentChanges: [{ text: operation.slice(0, -5) }],
    });
    expect(
      await client.sendRequest("textDocument/completion", {
        textDocument: { uri },
        position: { line: 3, character: 9 },
      }),
    ).toMatchObject([{ label: "now" }]);
    const view = [
      "use pkg::vx::all",
      "fn card() -> Html",
      "  <main><button dis",
    ];
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 5 },
      contentChanges: [{ text: view.join("\n") }],
    });
    expect(
      await client.sendRequest("textDocument/completion", {
        textDocument: { uri },
        position: { line: 2, character: view[2]!.length },
      }),
    ).toMatchObject([{ label: "disabled", textEdit: { newText: "disabled" } }]);
    const handler = [
      "trait Feed<T>",
      "  fn next(self) -> T",
      "fn read() -> String",
      "  try",
      "    Feed<String>::next()",
      "  Feed<String>::next(tail):",
      '    tail("ready")',
    ];
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 6 },
      contentChanges: [{ text: handler.join("\n") }],
    });
    expect(
      await client.sendRequest("textDocument/definition", {
        textDocument: { uri },
        position: { line: 5, character: handler[5]!.indexOf("next") },
      }),
    ).toMatchObject([{ uri, range: { start: { line: 1, character: 5 } } }]);
    expect(
      await client.sendRequest("textDocument/hover", {
        textDocument: { uri },
        position: { line: 6, character: 5 },
      }),
    ).toMatchObject({
      contents: {
        value: expect.stringContaining("tail: fn(String) -> String"),
      },
    });
    const member = [
      "obj Ticket { title: String }",
      "fn id<T>(value:T) -> T = value",
      "fn first(item: Ticket) -> String = id(item).",
    ];
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 7 },
      contentChanges: [{ text: member.join("\n") }],
    });
    expect(
      await client.sendRequest("textDocument/completion", {
        textDocument: { uri },
        position: { line: 2, character: member[2]!.length },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "title", detail: "title: String" }),
      ]),
    );
    expect(
      await client.sendRequest("textDocument/typeDefinition", {
        textDocument: { uri },
        position: { line: 2, character: member[2]!.lastIndexOf("item") },
      }),
    ).toMatchObject([
      {
        uri,
        range: { start: { line: 0, character: member[0]!.indexOf("Ticket") } },
      },
    ]);
    const library = await client.sendRequest(
      "voyd/readLibrary",
      "voyd-library:/std/optional.voyd",
    );
    expect(library).toContain("type Optional");
    expect(await client.sendRequest("voyd/readLibrary", uri)).toBeNull();
    const tick = { line: 2, character: 4 };
    const request = {
      textDocument: { uri },
      range: { start: tick, end: tick },
      context: { diagnostics: [], only: ["refactor"] },
    };
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 8 },
      contentChanges: [{ text: operation.replace(": (Clock)", "") }],
    });
    const insert = { line: 2, character: 9 };
    expect(
      await client.sendRequest("textDocument/codeAction", request),
    ).toMatchObject([
      {
        title: "Make inferred effects explicit",
        kind: "refactor.rewrite",
        edit: {
          changes: {
            [uri]: [
              { range: { start: insert, end: insert }, newText: ": (Clock)" },
            ],
          },
        },
      },
    ]);
    await client.sendNotification("textDocument/didChange", {
      textDocument: { uri, version: 9 },
      contentChanges: [{ text: operation }],
    });
    expect(
      await client.sendRequest("textDocument/codeAction", request),
    ).toEqual([]);
    await client.sendRequest("shutdown");
    await client.sendNotification("exit");
    expect(await closed).toEqual([0, null]);
  } finally {
    client.dispose();
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

it("checks the mutable Site in the vx-static journal on open and after edits", async () => {
  const { child, client } = launch();
  const uri = new URL(
    "../../../../apps/cli/templates/vx-static/src/journal.voyd",
    import.meta.url,
  ).href;
  const text = staticFiles["src/journal.voyd"];
  const doc = TextDocument.create(uri, "voyd", 1, text);
  const token = (needle: string, length: number) => {
    const offset = text.indexOf(needle);
    expect(offset).toBeGreaterThanOrEqual(0);
    return {
      start: doc.positionAt(offset),
      end: doc.positionAt(offset + length),
    };
  };
  const receiver = token("site.add", "site".length);
  const binding = token("var site", "var".length);
  try {
    const { first } = await openDocument(client, uri, text);
    expect(first).toMatchObject({ uri, version: 1, diagnostics: [] });
    expect(
      await client.sendRequest("textDocument/hover", {
        textDocument: { uri },
        position: receiver.start,
      }),
    ).toMatchObject({
      contents: {
        value: expect.stringContaining("site: Site"),
      },
    });

    const edit = async (version: number, keyword: string) => {
      const updated = diagnostics(client);
      await client.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ range: binding, text: keyword }],
      });
      return updated;
    };
    expect(await edit(2, "let")).toMatchObject({
      version: 2,
      diagnostics: [
        { code: "access", range: receiver },
        { code: "access", range: token("site.add(post.file()", "site".length) },
      ],
    });
    expect(await edit(3, "var")).toMatchObject({ version: 3, diagnostics: [] });
  } finally {
    client.dispose();
    child.kill();
  }
});

it("merges overlapping projects and clears diagnostics on close and reopen", async () => {
  const { child, client } = launch();
  const root = "file:///voyd-diagnostic-smoke/src/";
  const uri = root + "shared.voyd";
  const consumer = root + "consumer.voyd";
  const caller = "use src::shared::value\nfn read() -> i32 = value()";
  const valid = "pub fn value() -> i32 = 42";
  const open = (uri: string, text: string) =>
    client.sendNotification("textDocument/didOpen", {
      textDocument: { uri, languageId: "voyd", version: 1, text },
    });
  const close = () =>
    client.sendNotification("textDocument/didClose", { textDocument: { uri } });
  try {
    const { first } = await openDocument(client, consumer, caller);
    expect(first.diagnostics.length).toBeGreaterThan(0);
    const resolved = diagnostics(client, consumer);
    await open(uri, valid);
    // The importing document's version did not change.
    expect(await resolved).toMatchObject({ version: 1, diagnostics: [] });
    const next = diagnostics(client, root + "other.voyd");
    await open(root + "other.voyd", caller);
    expect((await next).diagnostics).toEqual([]);

    const update = diagnostics(client, uri, 3);
    for (const [version, value] of [
      [2, "unknown"],
      [3, "false"],
    ] as const)
      await client.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text: valid.replace("42", value) }],
      });
    expect(await update).toMatchObject({
      version: 3,
      diagnostics: [{ code: "type", message: expect.stringContaining("bool") }],
    });
    const cleared = diagnostics(client, uri);
    await close();
    expect((await cleared).diagnostics).toEqual([]);
    const opened = diagnostics(client, uri);
    await open(uri, valid);
    expect(await opened).toMatchObject({ version: 1, diagnostics: [] });
    const reopened = diagnostics(client, uri, 1);
    await close();
    await open(uri, valid);
    expect(await reopened).toMatchObject({ version: 1, diagnostics: [] });
  } finally {
    client.dispose();
    child.kill();
  }
});

async function openDocument(
  client: ProtocolConnection,
  uri: string,
  text: string,
) {
  client.listen();
  const initialized = await client.sendRequest("initialize", {
    processId: null,
    rootUri: null,
    capabilities: {},
  });
  await client.sendNotification("initialized", {});
  const opened = diagnostics(client);
  await client.sendNotification("textDocument/didOpen", {
    textDocument: { uri, languageId: "voyd", version: 1, text },
  });
  return { initialized, first: await opened };
}

function launch() {
  const runtime = process.env.VOYD_LSP_RUNTIME ?? "source";
  if (runtime === "vscode") {
    const server = fileURLToPath(
      new URL("../../../../apps/vscode/dist/server.js", import.meta.url),
    );
    const child = fork(server, ["--node-ipc"], { execArgv: [] });
    const client = createProtocolConnection(
      new IPCMessageReader(child),
      new IPCMessageWriter(child),
    );
    return { child, client };
  }
  if (runtime !== "source" && runtime !== "dist")
    throw new Error("Unknown VOYD_LSP_RUNTIME");
  const file = runtime === "source" ? "../server.ts" : "../../dist/server.js";
  const args =
    runtime === "source" ? ["--conditions=voyd-source", "--import", "tsx"] : [];
  const target = fileURLToPath(new URL(file, import.meta.url));
  const child = spawn(process.execPath, [...args, target, "--stdio"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const client = createProtocolConnection(child.stdout, child.stdin);
  return { child, client };
}

function diagnostics(
  client: ProtocolConnection,
  uri?: string,
  version?: number,
) {
  return new Promise<PublishDiagnosticsParams>((resolve, reject) => {
    const listener = client.onNotification(
      "textDocument/publishDiagnostics",
      (params: PublishDiagnosticsParams) => {
        if (uri && params.uri !== uri) return;
        if (version !== undefined && params.version !== version) return;
        listener.dispose();
        closed.dispose();
        resolve(params);
      },
    );
    const closed = client.onClose(() =>
      reject(new Error("Language server closed before publishing diagnostics")),
    );
  });
}
