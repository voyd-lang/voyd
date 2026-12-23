import { statSync } from "node:fs";
import path from "node:path";
import { analyze } from "@voyd-lang/compiler/analysis.js";
import { loadNodeSources } from "../node-sources.js";
import type { CompileOptions, Diagnostic } from "../shared.js";
import { createDocumentationModel, type DocumentationModel } from "./model.js";
import { renderDocumentationHtml } from "./render-html.js";

export type DocumentationOutputFormat = "html" | "json";
export type DocumentationOptions = Omit<CompileOptions,"entryPath"> & {
  entryPath: string;
  format?: DocumentationOutputFormat;
  namespace?: string;
};

export const generateDocumentation = async ({
  entryPath, format = "html", namespace, ...options
}: DocumentationOptions): Promise<{
  content: string;
  diagnostics: Diagnostic[];
  model: DocumentationModel;
  format: DocumentationOutputFormat;
}> => {
  const entry = options.source !== undefined || options.files
    ? entryPath
    : documentationEntry(entryPath);
  const inputs = loadNodeSources({ ...options, entryPath: entry });
  const analysis = analyze(inputs);
  const model = createDocumentationModel({ analysis, entryPath: inputs.entryPath, namespace });
  return {
    content: format === "json" ? renderDocumentationJson({ model }) : renderDocumentationHtml({ model }),
    diagnostics: analysis.diagnostics,
    model,
    format,
  };
};

export const renderDocumentationJson = ({ model }: { model: DocumentationModel }) =>
  JSON.stringify(model, null, 2) + "\n";

const documentationEntry = (input: string) => {
  if (!statSync(input, { throwIfNoEntry: false })?.isDirectory()) return input;
  const entry = ["pkg.voyd", "main.voyd", "src/pkg.voyd", "src/main.voyd"]
    .map((name) => path.join(input, name))
    .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!entry) throw new Error(`No pkg.voyd or main.voyd in ${input}`);
  return entry;
};

export { createDocumentationModel, renderDocumentationHtml };
export type * from "./model.js";
