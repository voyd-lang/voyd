import { grant } from "@voyd-lang/js-host";
import type { SourceFile } from "./diagnostics.js";
import { checkSource } from "./source-policy.js";
import { normalizePath, type SourceInputs as Inputs } from "./sources.js";

type Lookup = { module: string; package_name: string; path: string };
type File = { file: string; source: string; module: string };
const identifier = /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u;
const modulePath = (path: string) =>
  path.endsWith(".voyd") &&
  path
    .slice(0, -5)
    .split("/")
    .every((part) => identifier.test(part));

// Send small virtual trees once instead of round-tripping candidate paths
// for every possible import. Bound speculative transfer of unused sources.
// Fall back to individual probes for non-module paths and package layouts.
export function workspaceFiles(inputs: Inputs): SourceFile[] | undefined {
  if (!inputs.workspace || inputs.sourcePolicy) return;
  const root = inputs.sourceRoot!;
  const prefix = root.endsWith("/") ? root : root + "/";
  const files = [{ file: inputs.entryPath, source: inputs.source! }];
  // The editor stress project has 99,001 functions in about four
  // million UTF-16 code units. Count every extra path and source.
  let budget = 4 * 1024 * 1024;
  for (const [file, source] of inputs.workspace) {
    if (file === inputs.entryPath) continue;
    // An unused editor buffer must not introduce a host encoding error.
    if (typeof source !== "string" || /[\ud800-\udfff]/u.test(source)) return;
    budget -= file.length + source.length;
    if (budget < 0 || !file.startsWith(prefix)) return;
    const path = file.slice(prefix.length);
    if (path.startsWith("pkg/") || path.includes("/pkg/") || !modulePath(path))
      return;
    files.push({ file, source });
  }
  return files;
}

export function reader(inputs: Inputs, sources: Record<string, string>) {
  const files = inputs.sourcePolicy && new Map<string, string>();
  const roots = new Map<string, string | undefined>([["", inputs.sourceRoot]]);
  const missing = new Set<string>();
  return grant.handler(
    "voyd.compiler.sources.read",
    (control, lookups: Lookup[]) => {
      const found: File[] = [];
      for (const { module, package_name: name, path } of lookups) {
        // Quoted source identifiers can contain punctuation. They are
        // never filesystem components, even when used in a qualified name.
        if (!modulePath(path)) continue;
        if (!roots.has(name)) {
          if (!/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(name)) continue;
          const root = Object.hasOwn(inputs.packages ?? {}, name)
            ? inputs.packages![name]
            : inputs.resolvePackage?.(name);
          roots.set(name, root);
        }
        const root = roots.get(name);
        if (!root) continue;
        const file = normalizePath(path, root);
        if (missing.has(file)) continue;
        const source = sources[file] ?? inputs.readFile?.(file);
        if (source === undefined) {
          missing.add(file);
          continue;
        }
        if (files)
          checkSource(inputs, file, {
            module,
            packageName: name || undefined,
            files,
          });
        sources[file] = source;
        found.push({ module, file, source });
      }
      return control.tail(found);
    },
  );
}
