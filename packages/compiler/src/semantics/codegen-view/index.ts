import type { Artifact, Site, Span, TypeId } from "@voyd-lang/lib/abi.js";
export type { Artifact, Site, Span, TypeId };
export { visitTargets, visitWitnesses } from "./references.js";
/** Backend input. Types are canonical and every call has one resolved target.
 * Variables identify slots within a function. A writable place is an explicit
 * value of type "$place". Branches can terminate with type "never". */
export type IR = { type: TypeId; span: Span } & (
  | { kind: "literal"; value: number | bigint | boolean | string | null }
  | { kind: "get"; slot: number }
  | { kind: "set"; slot: number; value: IR }
  | { kind: "block"; items: IR[] }
  | { kind: "if"; condition: IR; yes: IR; no: IR }
  | { kind: "while"; condition: IR; body: IR }
  | { kind: "break" | "continue" }
  | { kind: "return"; value: IR }
  | { kind: "binary"; op: string; left: IR; right: IR }
  | { kind: "unary"; op: string; value: IR }
  | { kind: "call"; target: string; args: IR[] }
  | {
      kind: "runtime";
      op: string;
      args: IR[];
      data?: Omit<Site, "op" | "span" | "type" | "inputs">;
    }
);
export type FunctionView = {
  id: string;
  debugName?: string;
  /** Public entry names, including aliases of the same declaration. */
  exportNames: string[];
  /** An adapter contract remains visible even in an overload family. */
  exportedExternal?: boolean;
  span: Span;
  effects: string[];
  params: TypeId[];
  locals: TypeId[];
  result: TypeId;
  body: IR;
};
export type ProgramCodegenView = {
  functions: FunctionView[];
  types: Artifact["types"];
  tests: Artifact["tests"];
};
