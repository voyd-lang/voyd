import { existsSync } from "node:fs";
import path from "node:path";
import {
  createAnalysisSession,
  type AnalysisSession,
} from "@voyd-lang/sdk/analysis";
import { detectSrcRootForPath } from "@voyd-lang/lib/resolve-package.js";
import {
  analyzeEntry,
  normalize,
  toFilePath,
  type EntryCache,
  type ProjectAnalysis,
} from "./project.js";

/** All entries in a revision see the same immutable overlay. After an edit
 * revalidate each entry's inputs before asking the compiler to check it. */
export class Workspace {
  readonly #documents = new Map<string, string>();
  readonly #projects = new Map<string, ProjectAnalysis>();
  readonly #entries = new Map<string, EntryCache & { users: Set<string> }>();
  readonly #sessions = new Map<string, AnalysisSession>();
  #overlay?: ReadonlyMap<string, string>;

  update(uri: string, source: string) {
    this.#documents.set(toFilePath(uri), source);
    this.invalidate();
  }

  close(uri: string) {
    const file = toFilePath(uri);
    this.#documents.delete(file);
    // A main or package root discovered on disk may never have opened
    // in the editor. Release it when its last requesting buffer closes.
    for (const [entry, cache] of this.#entries) {
      cache.users.delete(file);
      if (!cache.users.size) {
        this.#entries.delete(entry);
        this.#sessions.delete(entry);
      }
    }
    if (!this.#documents.size) this.#sessions.clear();
    this.invalidate();
  }

  invalidate() {
    this.#overlay = undefined;
    this.#projects.clear();
  }

  project(uri: string): ProjectAnalysis {
    const file = toFilePath(uri);
    for (const entry of candidateEntries(file, this.#documents)) {
      const project = this.#analyze(entry, file);
      if (project.documents.has(file)) return project;
    }
    // A newly created file may not be reachable from any root yet.
    return this.#analyze(file, file);
  }

  #analyze(entryPath: string, file: string) {
    let cache = this.#entries.get(entryPath);
    if (!cache) {
      cache = { session: () => this.#session(entryPath), users: new Set() };
      this.#entries.set(entryPath, cache);
    }
    if (this.#documents.has(file)) cache.users.add(file);
    const cached = this.#projects.get(entryPath);
    if (cached) return cached;
    const analysis = analyzeEntry(
      {
        entryPath,
        openDocuments: (this.#overlay ??= new Map(this.#documents)),
      },
      cache,
    );
    this.#projects.set(entryPath, analysis);
    return analysis;
  }

  // The analyzer holds one checked graph. Keep a small working set across
  // overlapping roots, without allocating one Wasm instance per open file.
  // Only actual checks (including rename validation) touch this order.
  #session(entry: string) {
    let session = this.#sessions.get(entry);
    this.#sessions.delete(entry);
    if (!session && this.#sessions.size >= 3) {
      const [oldest, idle] = this.#sessions.entries().next().value!;
      this.#sessions.delete(oldest);
      session = idle;
    }
    session ??= createAnalysisSession();
    this.#sessions.set(entry, session);
    return session;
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
