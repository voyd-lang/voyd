import type { SourceFile } from "./diagnostics.js";
import type { SelfHostedSyntax } from "./selfhost/types.js";
import { normalizePath, SourceError, type SourceInputs } from "./sources.js";

/** Authorize actual candidates before sending any of their contents to the
 * compiler. A denial aborts the entire lookup, including alternate layouts. */
export function checkSource(
  inputs: SourceInputs,
  file: string,
  dependency?: {
    module: string;
    packageName?: string;
    files: Map<string, string>;
  },
) {
  const policy = inputs.sourcePolicy;
  if (policy === undefined) return;
  const path = normalizePath(file);
  const real = inputs.realPath?.(file);
  const { module, packageName } = dependency ?? {};
  for (const candidate of real && real !== path ? [path, real] : [path]) {
    const sourceRoot =
      candidate !== path && path.startsWith(inputs.sourceRoot + "/")
        ? (inputs.realPath?.(inputs.sourceRoot) ?? inputs.sourceRoot)
        : inputs.sourceRoot;
    const reason = policy({ file: candidate, sourceRoot, module, packageName });
    if (reason === undefined) continue;
    const target = candidate === path ? path : `${path} (${candidate})`;
    const message = `Source denied: ${target}: ${reason}`;
    if (!dependency) throw new SourceError(file, message);
    throw new DeniedDependency(
      file,
      `${message} (module ${module})`,
      dependency,
    );
  }
  if (dependency) dependency.files.set(dependency.module, file);
}

export class DeniedDependency extends SourceError {
  constructor(
    file: string,
    message: string,
    readonly dependency: { module: string; files: Map<string, string> },
  ) {
    super(file, message);
  }

  // The compiler requests candidates in batches without importer spans.
  // Only on failure, walk parsed use declarations in already allowed files.
  // A qualified expression or a speculative probe may have no such chain.
  async explain(
    inputs: SourceInputs,
    sources: Record<string, string>,
    parse: (source: SourceFile) => Promise<SelfHostedSyntax>,
  ): Promise<SourceError> {
    const { files, module: denied } = this.dependency;
    const entry = inputs.entryPath;
    const prefix = inputs.sourceRoot.replace(/\/?$/, "/");
    const relative = (
      entry.startsWith(prefix) ? entry.slice(prefix.length) : entry
    ).replace(/\.voyd$/, "");
    const start = ["src", ...relative.split("/").filter(Boolean)];
    if (start.at(-1) === "pkg") start.pop();
    const queue = [{ file: entry, chain: [start.join("::")] }];
    const seen = new Set([entry]);
    for (const { file, chain } of queue) {
      const owner = chain.at(-1)!;
      const syntax = await parse({ file, source: sources[file]! });
      for (const item of syntax.declarations) {
        if (item.kind !== "use") continue;
        let name = absoluteImport(owner, item.result);
        while (name.includes("::")) {
          if (name === denied)
            return new SourceError(
              this.file,
              `${this.message}\nImport chain: ${[...chain, name].join(" -> ")}`,
              item.span,
            );
          const next = files.get(name);
          if (next && !seen.has(next)) {
            seen.add(next);
            queue.push({ file: next, chain: [...chain, name] });
          }
          name = name.slice(0, name.lastIndexOf("::"));
        }
      }
    }
    return this;
  }
}

function absoluteImport(owner: string, path: string) {
  if (path.startsWith("self::")) return owner + path.slice(4);
  if (path.startsWith("src::") && owner.startsWith("pkg::"))
    return owner.split("::").slice(0, 2).join("::") + path.slice(3);
  if (!path.startsWith("super::")) return path;
  while (path.startsWith("super::")) {
    owner = owner.slice(0, owner.lastIndexOf("::"));
    path = path.slice(7);
  }
  return owner + "::" + path;
}
