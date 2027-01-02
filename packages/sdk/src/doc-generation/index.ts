import { statSync } from "node:fs";
import path from "node:path";
import { loadSelfHostedCompiler } from "../selfhost.js";
import { SourceError } from "../sources.js";
import type { CompileOptions, Diagnostic } from "../shared.js";
import type { DocumentationModel } from "./model.js";
import {
  renderDocumentationHtml,
  renderDocumentationSite,
} from "./render-html.js";

export type DocumentationOutputFormat = "html" | "json";
export type DocumentationOptions = Omit<CompileOptions, "entryPath"> & {
  entryPath: string;
  format?: DocumentationOutputFormat;
  namespace?: string;
  compiler?: string;
  /** Split HTML into an entry file and sibling module pages. */
  htmlFileName?: string;
};

export const generateDocumentation = async ({
  entryPath,
  format = "html",
  htmlFileName,
  namespace,
  ...options
}: DocumentationOptions): Promise<{
  content: string;
  pages: Map<string, string>;
  diagnostics: Diagnostic[];
  model: DocumentationModel;
  format: DocumentationOutputFormat;
}> => {
  const { model, diagnostics } = await documentEntry({
    ...options,
    entryPath,
    namespace,
  });
  const output =
    format === "json"
      ? {
          content: renderDocumentationJson({ model }),
          pages: new Map<string, string>(),
        }
      : renderDocumentationSite({ model, htmlFileName });
  return { ...output, diagnostics, model, format };
};

const documentEntry = async ({
  entryPath,
  compiler,
  namespace,
  ...options
}: DocumentationOptions) => {
  try {
    const entry =
      options.source !== undefined || options.files
        ? entryPath
        : documentationEntry(entryPath);
    const sdk = await loadSelfHostedCompiler(compiler);
    return sdk.document({ ...options, entryPath: entry, namespace });
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    return {
      model: { entryModule: namespace ?? "src", modules: [] },
      diagnostics: [error.diagnostic],
    };
  }
};

export const renderDocumentationJson = ({
  model,
}: {
  model: DocumentationModel;
}) => JSON.stringify(model, null, 2) + "\n";

const documentationEntry = (input: string) => {
  if (!statSync(input, { throwIfNoEntry: false })?.isDirectory()) return input;
  const entry = ["pkg.voyd", "main.voyd", "src/pkg.voyd", "src/main.voyd"]
    .map((name) => path.join(input, name))
    .find((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
  if (!entry)
    throw new SourceError(input, `No pkg.voyd or main.voyd in ${input}`);
  return entry;
};

export { renderDocumentationHtml, renderDocumentationSite };
export type * from "./model.js";
