import type { Diagnostic, Span } from "../diagnostics.js";
import type { Operation } from "@voyd-lang/lib/abi.js";
import type { PublicCapabilities } from "../bindings.js";
import type { CompileResult } from "../shared.js";

/** Each invocation owns the graph reachable from its entry. Source offsets
 * use UTF-16, including in identifiers, documentation and interpolations. */
export type SelfHostedAnalysis = {
  diagnostics: Diagnostic[];
  sources: Record<string, string>;
  modules: Readonly<
    Record<
      string,
      {
        readonly declarations: readonly Readonly<SelfHostedDeclaration>[];
      }
    >
  >;
};

export type SelfHostedInspection = SelfHostedAnalysis & {
  /** Rendered implementation templates, in application order. */
  expansions?: string;
  view?: SelfHostedView;
  api?: { capabilities: PublicCapabilities; externals: string[] };
};

/** A static decision in the lowered program before optional Wasm post-link.
 * Emitted operations run if reached. These are not runtime counts. */
export type PerformanceCost = {
  kind: "snapshot" | "copy" | "escape" | "closure" | "boxing" | "suspension";
  certainty: "emitted" | "possible" | "avoided";
  owner: string;
  ty: string;
  span: Span;
  reason: string;
  related: Span[];
};

export type SelfHostedResult = CompileResult<SelfHostedAnalysis>;

export type SelfHostedDeclaration = {
  module: string;
  name: string;
  kind: string;
  owner: string;
  visible: boolean;
  hidden: boolean;
  span: Span;
  name_span: Span;
  doc: string;
};

export type SelfHostedSyntax = {
  doc: string;
  no_prelude: boolean;
  diagnostics: Diagnostic[];
  declarations: (SelfHostedDeclaration & {
    trait_name: string;
    header: Span;
    generics: { names: string[]; bounds: string[]; spans: Span[] };
    params: {
      name: string;
      label: string;
      ty: string;
      span: Span;
      mutable: boolean;
      optional: boolean;
      visible: boolean;
      metadata: SelfHostedExpression[];
      initial: SelfHostedExpression;
      doc: string;
    }[];
    result: string;
    row: string[];
    explicit_row: boolean;
    resume: boolean;
    body: SelfHostedExpression;
    metadata: SelfHostedExpression[];
    attributes: {
      name: string;
      args: { key: string; value: string; span?: Span }[];
      span: Span;
    }[];
  })[];
};

export type SelfHostedExpression = {
  kind: string;
  name: string;
  span: Span;
  annotation: string;
  items: SelfHostedExpression[];
  labels: string[];
  label_spans: Span[];
};

/** Checked functions, indexed targets and type descriptors returned by
 * inspect_project. Names match the guest's ProgramCodegenView. */
export type SelfHostedView = {
  functions: {
    id: string;
    name: string;
    exports: string[];
    span: Span;
    params: string[];
    locals: string[];
    effects: string[];
    suspending: boolean;
    result: string;
    body: SelfHostedInstruction;
  }[];
  types: {
    id: string;
    kind: string;
    name: string;
    origin: number;
    doc: string;
    args: string[];
    fields: {
      name: string;
      ty: string;
      optional: boolean;
      visible: boolean;
      doc: string;
    }[];
    variants: string[];
    parents: string[];
    equality: number;
    hash: number;
    representation: string;
    reader: number;
    writer: number;
  }[];
  tables: { witnesses: string[]; targets: number[] }[];
  tests: { title: string; entry: string; span: Span }[];
  operations: Operation[];
  requirements: {
    entries: string[];
    run: Requirements;
    requests: Requirements[];
  }[];
};

export type SelfHostedInstruction = {
  kind: string;
  name: string;
  ty: string;
  slot: number;
  bits: bigint;
  span: Span;
  args: SelfHostedInstruction[];
  labels: string[];
  types: string[];
  row: string[];
  limit: string;
};

type Requirements = {
  capabilities: string[];
  operations: string[];
  externals: string[];
  services: string[];
};
