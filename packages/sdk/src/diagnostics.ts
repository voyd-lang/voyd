import type { Span } from "@voyd-lang/lib/abi.js";

/** Half-open source offsets count UTF-16 code units, as in JS and the LSP. */
export type { Span };
export type SourceFile = { file: string; source: string };
export type Diagnostic = {
  code: string;
  phase: "parse" | "resolve" | "type" | "emit";
  severity: "error" | "warning";
  message: string;
  /** At EOF, a delimiter an editor can append to complete this construct. */
  expectedEnd?: string;
  span: Span;
};
