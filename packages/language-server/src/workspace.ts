import { existsSync } from "node:fs";
import path from "node:path";
import type { CompileOptions } from "@voyd-lang/compiler/analysis.js";
import { detectSrcRootForPath } from "@voyd-lang/lib/resolve-package.js";
import {
  analyzeProject,
  normalize,
  toFilePath,
  type ProjectAnalysis,
} from "./project.js";

/** One editor session. A query reuses analysis only until an editor or disk
 * event. The compiler independently verifies contents on AST cache hits. */
export class Workspace {
  readonly #documents = new Map<string, string>();
  readonly #projects = new Map<string, ProjectAnalysis>();
  readonly #parseCache: NonNullable<CompileOptions["parseCache"]> = new Map();

  update(uri: string, source: string) {
    this.#documents.set(toFilePath(uri), source);
    this.invalidate();
  }

  close(uri: string) {
    this.#documents.delete(toFilePath(uri));
    if (!this.#documents.size) this.#parseCache.clear();
    this.invalidate();
  }

  invalidate() {
    this.#projects.clear();
  }

  project(uri: string): ProjectAnalysis {
    const file = toFilePath(uri);
    for (const entry of candidateEntries(file, this.#documents)) {
      const project = this.#analyze(entry);
      if (project.documents.has(file)) return project;
    }
    // A newly created file may not be reachable from any root yet.
    return this.#analyze(file);
  }

  #analyze(entryPath: string) {
    const cached = this.#projects.get(entryPath);
    if (cached) return cached;
    const analysis = analyzeProject({
      entryPath,
      openDocuments: this.#documents,
      parseCache: this.#parseCache,
    });
    this.#projects.set(entryPath, analysis);
    return analysis;
  }
}

// Prefer open roots. A package and an application can share one directory
// while importing different modules. Only use a root that reaches this file.
function* candidateEntries(
  file: string,
  openDocuments: ReadonlyMap<string, string>,
) {
  if (["main.voyd", "pkg.voyd"].includes(path.basename(file))) return;
  const root = detectSrcRootForPath(file);
  for (let dir = path.dirname(path.resolve(file)); ; dir = path.dirname(dir)) {
    const entries = ["main.voyd", "pkg.voyd"].map((name) =>
      normalize(path.join(dir, name)),
    );
    for (const entry of entries) if (openDocuments.has(entry)) yield entry;
    for (const entry of entries)
      if (!openDocuments.has(entry) && existsSync(entry)) yield entry;
    if (dir === root || dir === path.dirname(dir)) return;
  }
}
