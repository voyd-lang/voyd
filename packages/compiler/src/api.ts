import type { Artifact } from "@voyd-lang/lib/abi.js";
import type { SourceFile, Diagnostic, Span } from "./source.js";
import type { Module } from "./parser/ast.js";
import type { ProgramCodegenView } from "./semantics/codegen-view/index.js";

export type {
  SourceFile,
  Diagnostic,
  Span,
  Module,
  ProgramCodegenView,
  Artifact,
};
export type CompileOptions = {
  entryPath: string;
  sourceRoot?: string;
  resolvePackage?: (name: string) => string | undefined;
  testScope?: "entry" | "all";
  source?: string;
  /** Source lookup only, no adapter loading. Keys are normalized physical paths. */
  readFile?: (path: string) => string | undefined;
  /** External package name to directory holding pkg.voyd. */
  packages?: Record<string, string>;
  /** Compiler-owned trusted modules, by logical name (std::prelude etc.). */
  std?: Record<string, string>;
  optimize?: boolean;
  /** Skip the final Binaryen passes when inspecting optimized Voyd lowering. */
  optimizeWasm?: boolean;
  instrument?: boolean;
  emitWasmText?: boolean;
  includeTests?: boolean;
  /** Request the receiver members at one source token without retaining an
   * expression type map or making editor data part of the generated code. */
  memberAt?: Pick<Span, "file" | "start">;
  parseCache?: Map<string, { source: string; module: Module }>;
};
export type Definition = {
  owner?: string;
  static?: boolean;
  type?: string;
  /** Nominal member owner, or the payload owner for optional access. */
  typeDefinition?: Span;
  name: string;
  kind:
    | "function"
    | "type"
    | "trait"
    | "field"
    | "parameter"
    | "variable"
    | "module"
    | "method"
    | "constant";
  span: Span;
  scope: Span;
  signature: string;
  doc?: string;
  /** For members, the resolved visibility outside the declaring module.
   * Module exports and re-exports are listed separately in Analysis.exports. */
  exported?: boolean;
};
export type ReceiverMember = {
  name: string;
  kind: "field" | "method";
  declaration?: Span;
  /** Field type at this use, after narrowing and generic substitution. */
  type?: string;
  optional?: boolean;
};
export type Reference = { span: Span; definition: Span };
export type Analysis = {
  sources?: Record<string, string>;
  imports?: { name: string; definition: Span; scope: Span; module?: string }[];
  exports?: Record<
    string,
    { name: string; definition: Span; module?: string }[]
  >;
  modules: Record<string, Module>;
  definitions: Definition[];
  references: Reference[];
  members?: ReceiverMember[];
  diagnostics: Diagnostic[];
  view?: ProgramCodegenView;
};
export type CompileResult =
  | {
      success: true;
      wasm: Uint8Array;
      artifact: Artifact;
      wasmText?: string;
      analysis: Analysis;
      diagnostics: Diagnostic[];
    }
  | { success: false; diagnostics: Diagnostic[]; analysis: Analysis };
