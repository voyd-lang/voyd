import type { Span } from "../source.js";
export type Node = { span: Span };
export type Named = Node & { name: string; nameSpan?: Span; doc?: string };
/** Token spans exclude type arguments. The owner covers the path before the final ::, including any specialization. */
type PathLocation = { nameSpan?: Span; ownerSpan?: Span; pathSpans?: Span[] };
export type TypeNode = Node &
  (
    | (PathLocation & { kind: "name"; name: string; args: TypeNode[] })
    | { kind: "union" | "intersection" | "tuple"; items: TypeNode[] }
    | { kind: "record"; fields: Field[] }
    | { kind: "fn"; params: Param[]; row?: Row; result: TypeNode }
  );
export type Field = Named & { type: TypeNode; pub: boolean; optional: boolean };
export type Param = Named & {
  type?: TypeNode;
  label?: string;
  mutable: boolean;
  optional: boolean;
  default?: Expr;
};
export type Generic = Named & { constraint?: TypeNode };
export type Row = Node & { types: TypeNode[]; open: boolean };
export type Attribute = Named & { args: Record<string, string> };
export type DeclBase = Named & {
  pub: boolean;
  attrs: Attribute[];
  /** Ends before any body, initializer or comments that introduce it. */
  header?: Span;
};
export type FnDecl = DeclBase & {
  kind: "fn";
  /** An unmarked impl method inherits visibility after resolving its owner. */
  priv?: boolean;
  generics: Generic[];
  params: Param[];
  row?: Row;
  result?: TypeNode;
  body?: Expr;
  resume: boolean;
  test?: string;
};
export type Decl =
  | FnDecl
  | (DeclBase &
      (
        | { kind: "object"; generics: Generic[]; fields: Field[] }
        | {
            kind: "union";
            generics: Generic[];
            variants: (Named & { fields: Field[] })[];
          }
        | { kind: "alias"; generics: Generic[]; type: TypeNode }
        | {
            kind: "trait";
            generics: Generic[];
            dependency?: TypeNode;
            methods: FnDecl[];
          }
        | {
            kind: "impl";
            generics: Generic[];
            trait?: TypeNode;
            target: TypeNode;
            methods: FnDecl[];
          }
        | { kind: "mod"; declarations: Decl[] }
        | { kind: "use"; path: string; pathSpans?: Span[]; alias?: string }
        | { kind: "const"; type?: TypeNode; value: Expr }
      ));
export type Module = Node & {
  declarations: Decl[];
  noPrelude: boolean;
  doc?: string;
};
export type Pattern = Node &
  (
    | { kind: "bind"; name: string }
    | { kind: "tuple"; items: Pattern[] }
    | { kind: "record"; fields: (Named & { value: Pattern })[] }
    | (PathLocation & {
        kind: "variant";
        name: string;
        args: TypeNode[];
        as?: string;
        asSpan?: Span;
        fields: (Named & { value: Pattern })[];
      })
    | { kind: "else" }
  );
export type Arg = Node & {
  label?: string;
  labelSpan?: Span;
  mutable: boolean;
  value: Expr;
};
export type Handler = Named & {
  modeSpan?: Span;
  trait: TypeNode;
  mode: "tail" | "resume";
  params: Param[];
  body: Expr;
};
export type Expr = Node &
  (
    | { kind: "number"; raw: string }
    | { kind: "string"; parts: (string | Expr)[] }
    | { kind: "bool"; value: boolean }
    | { kind: "void" | "break" | "continue" }
    | (PathLocation & {
        kind: "name";
        name: string;
        args: TypeNode[];
        ownerArgs?: TypeNode[];
      })
    | { kind: "block" | "array" | "tuple"; items: Expr[] }
    | {
        kind: "let";
        pattern: Pattern;
        mutable: boolean;
        type?: TypeNode;
        value: Expr;
      }
    | { kind: "assign" | "binary"; op: string; left: Expr; right: Expr }
    | { kind: "range"; start?: Expr; end?: Expr; inclusive: boolean }
    | { kind: "unary"; op: string; value: Expr }
    | { kind: "propagate"; value: Expr }
    | { kind: "is"; value: Expr; type: TypeNode }
    | { kind: "return"; value?: Expr }
    | { kind: "if"; branches: (Node & { condition?: Expr; body: Expr })[] }
    | {
        kind: "match";
        value: Expr;
        cases: (Node & { pattern: Pattern; body: Expr })[];
      }
    | { kind: "while"; condition: Expr; body: Expr }
    | { kind: "for"; pattern: Pattern; source: Expr; body: Expr }
    | { kind: "call"; callee: Expr; args: Arg[] }
    | (PathLocation & {
        kind: "member";
        receiver: Expr;
        name: string;
        args: TypeNode[];
        optional: boolean;
        trait?: TypeNode;
      })
    | { kind: "index"; receiver: Expr; index: Expr }
    | {
        kind: "record";
        type?: TypeNode;
        fields: (Node & { name?: string; value: Expr })[];
      }
    | {
        kind: "lambda";
        params: Param[];
        row?: Row;
        result?: TypeNode;
        body: Expr;
      }
    | { kind: "with"; trait: TypeNode; value: Expr; body: Expr }
    | { kind: "try"; open: boolean; body: Expr; handlers: Handler[] }
    | {
        kind: "html";
        name: string;
        attrs: (Named & { value: Expr })[];
        children: Expr[];
      }
  );
export type Expression<K extends Expr["kind"]> = Expr & { kind: K };
export type Declaration<K extends Decl["kind"]> = Decl & { kind: K };
