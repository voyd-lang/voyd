import * as vscode from "vscode";

const sourceMime = "application/vnd.voyd.indent";

export function registerPaste(context: vscode.ExtensionContext) {
  // Keep the rest of the extension available on older VS Code versions.
  if (
    !vscode.languages.registerDocumentPasteEditProvider ||
    !vscode.DocumentDropOrPasteEditKind
  )
    return;

  const kind = vscode.DocumentDropOrPasteEditKind.Text.append("voydIndent");
  context.subscriptions.push(
    vscode.languages.registerDocumentPasteEditProvider(
      "voyd",
      {
        prepareDocumentPaste(document, ranges, transfer) {
          // Record only whitespace, never the code before a partial selection.
          const [range] = ranges;
          const prefix =
            ranges.length === 1
              ? document
                  .lineAt(range.start)
                  .text.slice(0, range.start.character)
              : undefined;
          transfer.set(
            sourceMime,
            new vscode.DataTransferItem(
              prefix !== undefined && /^ *$/.test(prefix) ? prefix : "skip",
            ),
          );
        },
        async provideDocumentPasteEdits(document, ranges, transfer) {
          const [range] = ranges;
          if (
            ranges.length !== 1 ||
            !range.isEmpty ||
            !vscode.workspace
              .getConfiguration("voyd", document)
              .get("paste.adjustIndentation")
          )
            return;
          const line = document.lineAt(range.start).text;
          if (!/^ *$/.test(line)) return;
          const text = await transfer.get("text/plain")?.asString();
          if (!text || !text.includes("\n")) return;
          const prefix =
            (await transfer.get(sourceMime)?.asString()) ??
            recoverPrefix(document, text);
          const adjusted = alignBlock(
            text,
            prefix,
            line.slice(0, range.start.character),
          );
          if (adjusted === undefined || adjusted === text) return;

          // A regular text edit avoids a second indentation pass from snippets.
          const edit = new vscode.DocumentPasteEdit(
            "",
            "Paste with Voyd indentation",
            kind,
          );
          edit.additionalEdit = new vscode.WorkspaceEdit();
          edit.additionalEdit.insert(document.uri, range.start, adjusted);
          return [edit];
        },
      },
      {
        providedPasteEditKinds: [kind],
        copyMimeTypes: [sourceMime],
        pasteMimeTypes: ["text/plain"],
      },
    ),
  );
}

// Electron can fall back to plain text without firing the copy event.
// Recover omitted spaces only for a unique match in the current document.
function recoverPrefix(document: vscode.TextDocument, text: string) {
  if (!/^\S/.test(text)) return;
  const source = document.getText();
  const start = source.indexOf(text);
  if (start < 0 || source.indexOf(text, start + 1) !== -1) return;
  const lineStart = source.lastIndexOf("\n", start - 1) + 1;
  return source.slice(lineStart, start);
}

function alignBlock(text: string, prefix: string | undefined, target: string) {
  if (prefix !== undefined && !/^ *$/.test(prefix)) return;
  const lines = text.split(/\r?\n/);
  const first = lines[0].trimStart();
  if (!first || lines.some((line) => /^ *\t/.test(line))) return;
  const base =
    (prefix ?? "") + lines[0].slice(0, lines[0].length - first.length);
  // A flush first line alone is ambiguous when copied from another app.
  if (
    prefix === undefined &&
    !base &&
    !lines.slice(1).some((line) => /^\S/.test(line))
  )
    return;

  lines[0] = first;
  let hasBody = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (!line.startsWith(base)) return;
    lines[i] = target + line.slice(base.length);
    hasBody = true;
  }
  if (hasBody) return lines.join(text.includes("\r\n") ? "\r\n" : "\n");
}
