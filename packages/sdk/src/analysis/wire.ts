import type { Diagnostic, SourceFile, Span } from "../diagnostics.js";
import type {
  Declaration,
  EffectAddition,
  InferredEffects,
  Reference,
} from "./model.js";

// Fresh wire records are owned by the projection until it freezes them.
type Writable<T> = { -readonly [K in keyof T]: T[K] };

// Private ABI of src/editor_index.voyd. Compiled code and callers use
// the stable source model instead of depending on the wire format.
export type Index = {
  delta: boolean;
  reuse: boolean;
  // A browser may supply an older analyzer that always sends full lists.
  retained?: string[];
  retained_references?: string[];
  diagnostics: Diagnostic[];
  files: Sheet[];
  markup: { scope: string; name: string; definition: Span }[];
  bindings: {
    scope: string;
    name: string;
    definition: Span;
    module: string;
    visible: boolean;
  }[];
  references: (Reference & { generated?: string })[];
  fields: {
    scope: Span;
    name: string;
    span: Span;
    token: Span;
    ty: string;
    doc: string;
  }[];
  locals: (Inferred & {
    name: string;
    scope: Span;
    parameter: boolean;
    mutable: boolean;
  })[];
  inferred: Inferred[];
  rows: Writable<InferredEffects | EffectAddition>[];
  row_prefix?: number;
  row_suffix?: number;
  choices: {
    matched: boolean;
    members: {
      name: string;
      kind: "field" | "method";
      ty: string;
      optional: boolean;
      declaration: Span;
      generated?: string;
    }[];
  };
};
export type Inferred = { span: Span; ty: string; nominal: Span };
export type Sheet = {
  input: SourceFile;
  module: string;
  doc: string;
  prelude: boolean;
  valid: boolean;
  declarations: Entry[];
};
export type Entry = {
  generated?: string;
  module: string;
  name: string;
  kind: Declaration["kind"];
  span: Span;
  token: Span;
  header_end: number;
  owner: string;
  visible: boolean;
  doc: string;
  result: string;
  element: string;
  params: {
    name: string;
    label: string;
    span: Span;
    token: Span;
    ty: string;
    doc: string;
    visible: boolean;
    optional: boolean;
  }[];
  target?: Span;
};
