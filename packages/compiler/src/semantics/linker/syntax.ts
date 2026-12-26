import type { Definition, Module, Span } from "../../api.js";
import type {
  Decl,
  Expr,
  FnDecl,
  Named,
  Pattern,
  TypeNode,
} from "../../parser/ast.js";
import type { BoundModule } from "../modules.js";

type Syntax = { paths: SourcePath[]; definitions: Definition[] };
const indexes = new WeakMap<Module["declarations"], Syntax>();

/** A parsed tree can outlive a single analysis when the source is unchanged.
 * Only cache information read directly from the tree and its text. Module
 * lookup, exports, resolution, inferred signatures and diagnostics are fresh. */
export function scan(
  { ast, source }: Pick<BoundModule, "ast" | "source">,
  reuse: boolean,
): Syntax {
  const key = ast.declarations;
  const indexed = reuse && indexes.get(key);
  if (indexed) return indexed;
  const paths: SourcePath[] = [];
  const definitions: Definition[] = [];
  const section = (span: Span) =>
    source.slice(span.start, span.end).replace(/\s+/g, " ").trim();
  declarations({ ast, source, definitions, section });
  const record = (node: SourceRecord) =>
    recordFields(node, definitions, section);
  for (const decl of ast.declarations) {
    if (decl.kind !== "use" && decl.kind !== "mod")
      discover(decl, paths, record);
  }
  const result = { definitions, paths };
  if (reuse) indexes.set(key, result);
  return result;
}

function declarations({
  ast,
  source,
  definitions,
  section,
}: {
  ast: Module;
  source: string;
  definitions: Definition[];
  section: (span: Span) => string;
}) {
  const describe = (
    node: Named,
    kind: Definition["kind"],
    details: Partial<Definition> = {},
  ) => {
    definitions.push({
      name: node.name,
      kind,
      span: node.nameSpan ?? node.span,
      scope: ast.span,
      signature: details.signature ?? section(node.span),
      doc: node.doc,
      ...details,
    });
  };
  const method = (fn: FnDecl, owner: string, exported: boolean) =>
    describe(fn, "method", {
      owner,
      exported,
      static: fn.params[0]?.name !== "self",
      signature: signature(fn, source),
      type: fn.result && section(fn.result.span),
    });

  for (const decl of ast.declarations) {
    if (decl.kind === "use") continue;
    const exported = decl.pub;
    if (decl.kind === "impl") {
      const owner =
        decl.target.kind === "name"
          ? decl.target.name
          : section(decl.target.span);
      decl.methods.forEach((fn) => method(fn, owner, fn.pub));
      continue;
    }
    if (decl.kind === "fn") {
      if (decl.test === undefined) {
        describe(decl, "function", {
          exported,
          signature: signature(decl, source),
          type: decl.result && section(decl.result.span),
        });
      }
      continue;
    }
    if (decl.kind === "mod") {
      describe(decl, "module", { exported, signature: `mod ${decl.name}` });
      continue;
    }
    if (decl.kind === "const") {
      describe(decl, "constant", {
        exported,
        type: decl.type && section(decl.type.span),
      });
      continue;
    }
    if (decl.kind === "trait") {
      describe(decl, "trait", { exported, signature: header(decl, source) });
      decl.methods.forEach((fn) => method(fn, decl.name, exported));
      continue;
    }
    describe(decl, "type", {
      exported,
      signature:
        decl.kind === "union" ? header(decl, source) : section(decl.span),
    });
    if (decl.kind === "object") {
      decl.fields.forEach((field) =>
        describe(field, "field", {
          owner: decl.name,
          exported: field.pub,
          type: section(field.type.span),
        }),
      );
    }
    if (decl.kind === "union") {
      for (const variant of decl.variants) {
        describe(variant, "type", { owner: decl.name, exported });
        variant.fields.forEach((field) =>
          describe(field, "field", {
            owner: `${decl.name}::${variant.name}`,
            exported: field.pub,
            type: section(field.type.span),
          }),
        );
      }
    }
  }
}

/** Record fields also appear in parameter types and nested structural
 * declarations. Only type records introduce field definitions. */
function recordFields(
  node: SourceRecord,
  definitions: Definition[],
  text: (span: Span) => string,
) {
  const first = node.fields[0];
  if (!first || !("type" in first)) return;
  const owner = text(node.span);
  for (const field of node.fields) {
    if (!("type" in field)) continue;
    definitions.push({
      name: field.name,
      kind: "field",
      span: field.nameSpan ?? field.span,
      scope: node.span,
      owner,
      exported: field.pub,
      signature: text(field.span),
      type: text(field.type.span),
      doc: field.doc,
    });
  }
}

export type SourcePath = { name: string; span: Span; pathSpans?: Span[] };
type SourceRecord = Extract<Expr | Pattern | TypeNode, { kind: "record" }>;

const header = (decl: Decl, source: string) =>
  source
    .slice(decl.span.start, decl.span.end)
    .split(/\r?\n/)
    .find((line) => !line.trim().startsWith("@"))
    ?.trim() ?? decl.name;

const signature = (fn: FnDecl, source: string) =>
  source
    .slice(fn.span.start, fn.header?.end ?? fn.body?.span.start ?? fn.span.end)
    .replace(/^(@[^\n]*\n\s*)+/, "")
    .replace(/\s+/g, " ")
    .replace(/\s*=\s*$/, "")
    .trim();

/** A qualified use in a type or expression may be the only dependency edge.
 * Discover those before semantics enumerates implementations and exports. */
const discover = (
  node: unknown,
  paths: SourcePath[],
  record: (node: SourceRecord) => void,
): void => {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const child of node) discover(child, paths, record);
    return;
  }
  if (
    (node as SourceRecord).kind === "record" &&
    Array.isArray((node as SourceRecord).fields)
  )
    record(node as SourceRecord);
  const path = node as Partial<SourcePath>;
  if (path.name && path.span && path.pathSpans?.length)
    paths.push(path as SourcePath);
  for (const [key, child] of Object.entries(node)) {
    if (["span", "pathSpans", "nameSpan", "ownerSpan"].includes(key)) continue;
    discover(child, paths, record);
  }
};
