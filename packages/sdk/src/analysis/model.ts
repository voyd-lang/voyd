import type { Diagnostic, Span } from "../diagnostics.js";

/** A source snapshot. All offsets are half-open UTF-16 ranges. The
 * compiler resolves uses, overloads, visibility and member types. */
export type Analysis = Readonly<{
  sources: Readonly<Record<string, string>>;
  modules: Readonly<Record<string, Module>>;
  definitions: readonly Definition[];
  references: readonly Reference[];
  /** Checked functions with no written effect row. */
  inferredEffects: readonly InferredEffects[];
  /** Checked functions with additional effects absent from a written row. */
  effectAdditions: readonly EffectAddition[];
  /** Explicit imports. A scope with a prelude additionally sees the
   * exports of std::prelude, unless shadowed by its own bindings. */
  imports: readonly Import[];
  /** Visible markup constructors, including each provider overload. */
  markup: readonly Import[];
  exports: Readonly<Record<string, readonly Binding[]>>;
  /** Present only if the checker reached the requested receiver. */
  members?: readonly ReceiverMember[];
  diagnostics: readonly Diagnostic[];
}>;

export type InferredEffects = Readonly<{
  /** Full declaration and insertion point after the parameter list. */
  span: Span;
  nameSpan: Span;
  offset: number;
  /** Source spellings, including a trailing open for forwarded callbacks. */
  effects: readonly string[];
}>;

export type EffectAddition = InferredEffects &
  Readonly<{
    /** Last entry, bare type or empty insertion point of the written row.
     * Only the missing source spellings appear in effects. */
    written: Readonly<{
      kind: "empty" | "bare" | "list" | "open";
      start: number;
      end: number;
    }>;
  }>;

export type Module = Readonly<{
  name: string;
  span: Span;
  doc?: string;
  prelude: boolean;
  /** All declaration and local tokens in this file, including inline modules. */
  definitions: readonly Definition[];
  declarations: readonly Declaration[];
}>;

/** Declaration outlines omit bodies. Children are the members of an
 * inline module, trait, implementation or union, in source order. */
export type Declaration = Readonly<{
  kind:
    | "fn"
    | "let"
    | "test"
    | "obj"
    | "type"
    | "mod"
    | "derive"
    | "attribute"
    | "trait"
    | "impl"
    | "requirement"
    | "union"
    | "variant";
  name: string;
  nameSpan: Span;
  span: Span;
  visible: boolean;
  doc?: string;
  element?: string;
  /** Resolved declaration token of an alias or implementation target. */
  target?: Span;
  params: readonly Parameter[];
  declarations: readonly Declaration[];
}>;

export type Parameter = Readonly<{
  name: string;
  label: string;
  span: Span;
  nameSpan: Span;
  type: string;
  doc?: string;
  optional: boolean;
  visible: boolean;
}>;

/** Several generated members can share the token that requested them. */
export type DefinitionSpan = Span & { readonly generated?: string };

export type Definition = Readonly<{
  name: string;
  kind:
    | "function"
    | "type"
    | "derive"
    | "attribute"
    | "trait"
    | "field"
    | "parameter"
    | "variable"
    | "module"
    | "method"
    | "constant";
  span: DefinitionSpan;
  scope: Span;
  signature: string;
  doc?: string;
  owner?: string;
  static?: boolean;
  type?: string;
  typeDefinition?: Span;
  exported?: boolean;
}>;

export type Reference = Readonly<{
  span: Span;
  definition: DefinitionSpan;
  /** The import alias that owns this spelling, when distinct from its definition. */
  alias?: Span;
}>;
export type Binding = Readonly<{
  name: string;
  definition: Span;
  module?: string;
}>;
export type Import = Binding & Readonly<{ scope: Span }>;
export type ReceiverMember = Readonly<{
  kind: "method" | "field";
  name: string;
  type?: string;
  optional?: boolean;
  declaration?: DefinitionSpan;
}>;
