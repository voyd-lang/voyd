import type { EffectAddition, InferredEffects } from "@voyd-lang/sdk/analysis";
import {
  CodeActionKind,
  TextEdit,
  type CodeAction,
  type CodeActionParams,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import { autoImportActions } from "./imports.js";
import { covers, toFilePath, type ProjectAnalysis } from "./project.js";

export function codeActions(
  analysis: ProjectAnalysis,
  { textDocument: { uri }, range, context }: CodeActionParams,
): CodeAction[] {
  const allows = (kind: CodeActionKind) =>
    !context.only ||
    context.only.some(
      (only) => !only || kind === only || kind.startsWith(only + "."),
    );
  const fixes = allows(CodeActionKind.QuickFix);
  const rewrite = allows(CodeActionKind.RefactorRewrite);
  const actions = fixes
    ? autoImportActions({
        analysis,
        documentUri: uri,
        diagnostics: context.diagnostics,
      })
    : [];
  if (!rewrite && !fixes) return actions;

  const file = toFilePath(uri);
  const doc = analysis.documents.get(file);
  if (!doc || !analysis.isEditable(file)) return actions;
  const start = doc.offsetAt(range.start);
  const end = doc.offsetAt(range.end);
  const contains = ({ span }: InferredEffects) =>
    covers(span, file, start) && end <= span.end;
  const addition = analysis.effectAdditions.find(contains);
  const row = addition ?? analysis.inferredEffects.find(contains);
  if (!row) return actions;

  // A row violation is often diagnosed on a call. The client sends no
  // diagnostics for that call when the cursor is on the function name.
  const onName = covers(row.nameSpan, file, start) && end <= row.nameSpan.end;
  const diagnostics =
    addition && onName
      ? (analysis.diagnosticsByUri.get(uri) ?? [])
      : context.diagnostics;
  const diagnostic =
    fixes &&
    diagnostics.find(
      (item) =>
        item.source === "voyd" &&
        item.code === "effect" &&
        doc.offsetAt(item.range.start) >= row.span.start &&
        doc.offsetAt(item.range.end) <= (addition ? row.span.end : row.offset),
    );
  if (!diagnostic && !rewrite) return actions;
  const edit = addition
    ? extendRow(doc, addition)
    : TextEdit.insert(
        doc.positionAt(row.offset),
        ": (" + row.effects.join(", ") + ")",
      );
  // A written row is a promise at every call, even when the caller
  // overrides an effectful default. Keep a clean project error-free.
  if (
    row.effects.length &&
    !analysis.diagnostics.some((d) => d.severity === "error") &&
    !validEdit(analysis, doc, edit)
  )
    return actions;
  actions.push({
    title: addition
      ? "Add missing effects to declaration"
      : "Make inferred effects explicit",
    kind: diagnostic ? CodeActionKind.QuickFix : CodeActionKind.RefactorRewrite,
    diagnostics: diagnostic ? [diagnostic] : undefined,
    edit: { changes: { [uri]: [edit] } },
  });
  return actions;
}

function extendRow(doc: TextDocument, { written, effects }: EffectAddition) {
  const start = doc.positionAt(written.start);
  const end = doc.positionAt(written.end);
  // Follow a vertical list's indentation and line endings.
  const indent = doc.getText({
    start: { line: start.line, character: 0 },
    end: start,
  });
  const separator =
    indent.trim() === "" && written.kind !== "bare"
      ? (doc.getText().includes("\r\n") ? ",\r\n" : ",\n") + indent
      : ", ";
  const names = effects.join(separator);
  switch (written.kind) {
    case "bare":
      return TextEdit.replace(
        { start, end },
        "(" + doc.getText({ start, end }) + ", " + names + ")",
      );
    case "empty":
      return TextEdit.insert(start, names);
    case "list":
      return TextEdit.insert(end, separator + names);
    case "open":
      return TextEdit.insert(start, names + separator);
  }
}

// VS Code asks again as the cursor moves within the same function.
const checked = new WeakMap<ProjectAnalysis, Map<string, boolean>>();

function validEdit(
  analysis: ProjectAnalysis,
  doc: TextDocument,
  edit: TextEdit,
) {
  let cache = checked.get(analysis);
  if (!cache) checked.set(analysis, (cache = new Map()));
  const key = doc.uri + ":" + doc.offsetAt(edit.range.start);
  const prior = cache.get(key);
  if (prior !== undefined) return prior;
  const source = TextDocument.applyEdits(doc, [edit]);
  const next = analysis.withSources(new Map([[toFilePath(doc.uri), source]]));
  const valid = !next.diagnostics.some((d) => d.severity === "error");
  cache.set(key, valid);
  return valid;
}
