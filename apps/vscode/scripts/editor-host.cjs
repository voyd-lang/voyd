// Run inside the VS Code extension host, via check-editor.mjs.
const assert = require("node:assert/strict");
const { dirname, join } = require("node:path");
const { realpathSync, writeFileSync } = require("node:fs");
const { setTimeout: delay } = require("node:timers/promises");
const vscode = require("vscode");

const report = join(__dirname, "..", "checks.json");
exports.run = async function run() {
  try {
    await checkExtension();
    writeFileSync(
      report,
      JSON.stringify({
        passed: true,
        version: vscode.version,
        trusted: vscode.workspace.isTrusted,
      }),
    );
  } catch (error) {
    writeFileSync(
      report,
      JSON.stringify({ passed: false, error: String(error.stack ?? error) }),
    );
  }
};

async function checkExtension() {
  const { workspace, window, commands, languages, Uri } = vscode;
  const root = workspace.workspaceFolders[0].uri;
  const uri = Uri.joinPath(root, "src", "main.voyd");
  const doc = await workspace.openTextDocument(uri);
  await window.showTextDocument(doc);

  const extension = vscode.extensions.getExtension("voyd-lang.voyd-vscode");
  assert.ok(
    extension,
    "The installed Voyd extension must be active in the test profile",
  );
  assert.equal(doc.languageId, "voyd");
  await extension.activate();
  assert.equal(
    realpathSync(dirname(extension.extensionPath)),
    realpathSync(join(dirname(report), "extensions")),
  );
  if (!workspace.isTrusted) {
    await checkPaste();
    const config = workspace.getConfiguration("editor", doc);
    assert.equal(config.get("tabSize"), 2);
    assert.deepEqual(languages.getDiagnostics(uri), []);
    return;
  }
  const at = (word) => {
    const offset = doc.getText().indexOf(word);
    assert.ok(offset >= 0, "missing " + word);
    return doc.positionAt(offset);
  };
  const range = (word) =>
    new vscode.Range(at(word), at(word).translate(0, word.length));
  const replace = async (word, text) => {
    const changes = new vscode.WorkspaceEdit();
    changes.replace(uri, range(word), text);
    assert.ok(await workspace.applyEdit(changes));
  };
  const diagnostics = () => languages.getDiagnostics(uri);
  await until("diagnostic on the invalid fallback", () =>
    diagnostics().find(
      (d) => d.message.includes("i32") && doc.getText(d.range) === "false",
    ),
  );
  await replace("false", "0");
  await until(
    "cleared diagnostic after incremental edit",
    () => !diagnostics().length,
  );
  const hovers = await commands.executeCommand(
    "vscode.executeHoverProvider",
    uri,
    at("now"),
  );
  assert.match(
    hovers
      .flatMap((h) => h.contents)
      .map((item) => item.value ?? item)
      .join(" "),
    /now.*i32/,
  );

  const target = async (name) => {
    const definitions = await commands.executeCommand(
      "vscode.executeDefinitionProvider",
      uri,
      at(name),
    );
    assert.equal(definitions.length, 1, "definition of " + name);
    const [entry] = definitions;
    const dest = await workspace.openTextDocument(entry.targetUri ?? entry.uri);
    const selection = entry.targetSelectionRange ?? entry.range;
    assert.equal(dest.getText(selection), name);
    return dest;
  };
  const clock = await target("now");
  assert.equal(
    clock.uri.fsPath,
    Uri.joinPath(root, "src", "clock.voyd").fsPath,
  );
  const library = await target("Optional");
  assert.equal(library.uri.scheme, "voyd-library");
  assert.match(library.getText(), /pub type Optional<T>/);

  const [ticket] = await commands.executeCommand(
    "vscode.executeTypeDefinitionProvider",
    uri,
    at("ticket)."),
  );
  assert.ok(ticket, "type of the ticket parameter");
  assert.equal(
    doc.getText(ticket.targetSelectionRange ?? ticket.range),
    "Ticket",
  );

  const access = "keep(ticket).";
  await replace(access + "title", access);
  const title = await until(
    "member of an inferred generic result",
    async () => {
      const list = await commands.executeCommand(
        "vscode.executeCompletionItemProvider",
        uri,
        at(access).translate(0, access.length),
      );
      return list.items.find(({ label }) => (label.label ?? label) === "title");
    },
  );
  assert.equal(title.kind, vscode.CompletionItemKind.Field);
  assert.equal(title.detail, "title: String");
  await replace(access, access + "title");
  await replace("now()", "");
  const completion = await until(
    "members of the imported Clock trait",
    async () => {
      const pos = at("Clock::").translate(0, "Clock::".length);
      const list = await commands.executeCommand(
        "vscode.executeCompletionItemProvider",
        uri,
        pos,
      );
      return list.items.find(({ label }) => (label.label ?? label) === "now");
    },
  );
  assert.equal(completion.kind, vscode.CompletionItemKind.Method);
  await replace("Clock::", "Clock::now()");
  await doc.save();
  await until(
    "clean diagnostics after restoring the call",
    () => !diagnostics().length,
  );
}

async function until(description, inspect) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const result = await inspect();
    if (result) return result;
    await delay(75);
  }
  throw new Error("Timed out waiting for " + description);
}

async function checkPaste() {
  const { commands, env, workspace, window, Selection } = vscode;
  const source =
    "      if ready:\n        run()\n\n      finish()\n      reset()";
  const doc = await workspace.openTextDocument({
    language: "voyd",
    content: source + "\n  ",
  });
  const editor = await window.showTextDocument(doc);
  const config = workspace.getConfiguration("voyd", doc);
  assert.equal(config.get("paste.adjustIndentation"), true);
  const original = await env.clipboard.readText();
  const paste = async (expected) => {
    editor.selection = new Selection(5, 2, 5, 2);
    await commands.executeCommand("editor.action.clipboardPasteAction");
    await until("paste", () => doc.lineCount > 6);
    assert.equal(doc.getText(), source + "\n  " + expected);
    await commands.executeCommand("undo");
    await until("undo paste", () => doc.lineCount === 6);
  };
  try {
    editor.selection = new Selection(0, 6, 4, 13);
    await commands.executeCommand("editor.action.clipboardCopyAction");
    assert.equal(await env.clipboard.readText(), source.slice(6));
    await paste("if ready:\n    run()\n\n  finish()\n  reset()");
    await env.clipboard.writeText(source);
    await paste("if ready:\n    run()\n\n  finish()\n  reset()");
    await env.clipboard.writeText("finish()\n      reset()");
    await paste("finish()\n  reset()");
    const ambiguous = "run()\n        finish()";
    await env.clipboard.writeText(ambiguous);
    await paste(ambiguous);
    await config.update("paste.adjustIndentation", false, true);
    await env.clipboard.writeText(source);
    await paste(source);
  } finally {
    await env.clipboard.writeText(original);
    await config.update("paste.adjustIndentation", undefined, true);
  }
}
