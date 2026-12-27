import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  ConformanceHostInteraction,
  ConformanceHostScenario,
} from "./compiler-adapter.js";

export const loadConformanceManifest = (): ConformanceManifest => {
  const manifest = JSON.parse(
    readFileSync(resolve(root, "manifest.json"), "utf8"),
  ) as ConformanceManifest;
  if (manifest.version !== 2 || !manifest.suites?.length) {
    throw new Error("Expected a nonempty v2 conformance manifest");
  }

  const ids = new Set<string>();
  const register = (id: string) => {
    if (!/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(id) || ids.has(id)) {
      throw new Error(`Invalid or duplicate conformance ID ${id}`);
    }
    ids.add(id);
  };

  for (const suite of manifest.suites) {
    register(suite.id);
    if (
      !suite.cases.length ||
      !suite.modes.length ||
      suite.modes.some((mode) => !["debug", "optimized"].includes(mode)) ||
      new Set(suite.modes).size !== suite.modes.length
    ) {
      throw new Error(`Invalid cases or build modes for ${suite.id}`);
    }
    resolveConformanceEntry(suite.entry);
    for (const item of suite.cases) {
      register(item.id);
      if (!item.id.startsWith(`${suite.id}.`)) {
        throw new Error(`Case ${item.id} must be a child of ${suite.id}`);
      }
    }
  }
  return manifest;
};

export const resolveConformanceEntry = (file: string): string => {
  if (!/^cases\/(?:[\w-]+\/)*[\w-]+\.voyd$/.test(file)) {
    throw new Error(`Invalid conformance entry ${file}`);
  }
  return resolve(root, file);
};

const root = resolve(import.meta.dirname, "..");

export type DiagnosticExpectation = {
  kind: "diagnostic";
  code: string;
  /** Unique source fragment that the diagnostic must point at. */
  at: string;
  file?: string;
  exact?: boolean;
  /** Separate detection paths must agree on one report of this error. */
  single?: boolean;
  /** Identify the intended rule when a diagnostic category covers several causes. */
  mentions?: string[];
};

type Expectation =
  | DiagnosticExpectation
  | { kind: "equals"; value: unknown }
  | { kind: "cancelled"; suppressed?: string[] }
  | { kind: "panic"; reason: string; suppressed?: string[] }
  | {
      kind: "wasm";
      functions: string[];
      forbiddenFunctions?: string[];
      forbiddenExports: WebAssembly.ImportExportKind[];
      forbiddenImports: string[];
    };

export type ConformanceCase = {
  id: string;
  title: string;
  entryName?: string;
  host?: ConformanceHostScenario;
  interactions?: ConformanceHostInteraction[];
  expect: Expectation;
};

export type ConformanceManifest = {
  version: 2;
  suites: {
    id: string;
    entry: string;
    modes: ("debug" | "optimized")[];
    cases: ConformanceCase[];
  }[];
};
