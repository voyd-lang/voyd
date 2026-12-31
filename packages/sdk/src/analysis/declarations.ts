import type { Span } from "../diagnostics.js";
import type { Binding, Declaration, Definition, Module } from "./model.js";
import type { Entry, Inferred, Sheet } from "./wire.js";

export type FileIndex = {
  source: string;
  module?: Module;
  definitions: Definition[];
  scopes: Map<string, Span>;
  exports: Map<string, Binding[]>;
};

/** Assemble source outlines from the compiler's flat declaration order.
 * Keep one span per lexical module so scope comparisons also work on hits. */
export function declarations(
  sheet: Sheet,
  inferred: ReadonlyMap<string, Inferred>,
): FileIndex {
  const { file, source } = sheet.input;
  const fileIndex: FileIndex = {
    source,
    definitions: [],
    scopes: new Map(),
    exports: new Map(),
  };
  if (!sheet.valid) return fileIndex;
  const span = { file, start: 0, end: source.length };
  const root: Declaration[] = [];
  fileIndex.module = {
    name: sheet.module,
    span,
    doc: sheet.doc || undefined,
    prelude: sheet.prelude,
    definitions: fileIndex.definitions,
    declarations: root,
  };
  fileIndex.scopes.set(sheet.module, span);
  const sections = new Map([[sheet.module, root]]);
  let parent: { span: Span; children: Declaration[] } | undefined;
  let variants: Declaration[] = [];
  for (const item of sheet.declarations) {
    const scope = fileIndex.scopes.get(item.module)!;
    if (item.generated) {
      fileIndex.definitions.push({
        kind: "method",
        name: item.name,
        scope,
        owner: item.owner,
        span: { ...item.token, generated: item.name },
        static: item.params[0]?.name !== "self",
        signature: item.generated,
        doc: item.doc,
        type: item.result || undefined,
        exported: item.visible,
      });
      continue;
    }
    // Only these containers collect subsequent entries. Union variants
    // precede their parent. Leaves can all share the frozen empty list.
    const children: Declaration[] | undefined =
      item.kind === "mod" || item.kind === "impl" || item.kind === "trait"
        ? []
        : undefined;
    const decl: Declaration = {
      kind: item.kind,
      name: item.name,
      span: item.span,
      nameSpan: item.token,
      doc: item.doc || undefined,
      visible: item.visible,
      element: item.element || undefined,
      target: item.target,
      params: item.params.length ? item.params.map(parameter) : empty,
      declarations: item.kind === "union" ? variants : (children ?? empty),
    };
    const nested = item.module + "::" + item.name;
    if (item.kind === "mod" && children) {
      fileIndex.scopes.set(nested, item.span);
      sections.set(nested, children);
    }
    if (item.kind === "variant") variants.push(decl);
    else if (isMethod(item) && parent) {
      parent.children.push(decl);
      parent.span.end = item.span.end;
    } else {
      sections.get(item.module)!.push(decl);
      parent =
        children && item.kind !== "mod"
          ? { span: item.span, children }
          : undefined;
      if (item.kind === "union") variants = [];
    }
    if (item.kind === "test" || item.kind === "impl") continue;
    const result = item.result ? undefined : inferred.get(key(item.token));
    fileIndex.definitions.push(definition({ item, source, scope, result }));
    if (item.visible && !item.owner) {
      let bindings = fileIndex.exports.get(item.module);
      if (!bindings) fileIndex.exports.set(item.module, (bindings = []));
      bindings.push({
        name: item.name,
        definition: item.token,
        module: item.kind === "mod" ? nested : undefined,
      });
    }
    if (
      item.kind === "attribute" ||
      item.kind === "obj" ||
      item.kind === "variant" ||
      item.kind === "type"
    ) {
      const owner = item.owner ? item.owner + "::" + item.name : item.name;
      for (const field of decl.params) {
        fileIndex.definitions.push({
          kind: item.kind === "attribute" ? "parameter" : "field",
          name: field.name,
          span: field.nameSpan,
          scope,
          owner,
          signature: section(source, field.span),
          type: field.type,
          doc: field.doc || undefined,
          exported: field.visible,
        });
      }
    }
  }
  extendModules(root);
  return fileIndex;
}

export const key = (span: Span) => span.file + "\0" + span.start;
export const section = (source: string, span: Span) =>
  source.slice(span.start, span.end).replace(/\s+/g, " ").trim();

const empty = Object.freeze([]);
const parameter = (p: Entry["params"][number]) => ({
  name: p.name,
  label: p.label,
  nameSpan: p.token,
  span: p.span,
  type: p.ty,
  doc: p.doc || undefined,
  optional: p.optional,
  visible: p.visible,
});

function extendModules(declarations: readonly Declaration[]) {
  for (const d of declarations) {
    if (d.kind !== "mod") continue;
    extendModules(d.declarations);
    d.span.end = d.declarations.at(-1)?.span.end ?? d.span.end;
  }
}

function isMethod(item: Entry) {
  return item.kind === "requirement" || (item.kind === "fn" && !!item.owner);
}

function definition({
  item,
  source,
  scope,
  result,
}: {
  item: Entry;
  source: string;
  scope: Span;
  result?: Inferred;
}): Definition {
  const method = isMethod(item);
  const kind = method
    ? "method"
    : item.kind === "derive" || item.kind === "attribute"
      ? item.kind
      : item.kind === "fn"
        ? "function"
        : item.kind === "mod"
          ? "module"
          : item.kind === "trait"
            ? "trait"
            : item.kind === "let"
              ? "constant"
              : "type";
  const signature = () => {
    if (kind === "module") return "mod " + item.name;
    if (!method && !["fn", "union", "trait", "derive"].includes(item.kind))
      return section(source, item.span);
    const header = source
      .slice(item.span.start, item.header_end)
      .replace(/^(@[^\n]*\n\s*)+/, "")
      .replace(/\s+/g, " ")
      .trim();
    return result && item.kind === "fn" ? header + " -> " + result.ty : header;
  };
  return {
    kind,
    name: item.name,
    span: item.token,
    scope,
    signature: signature(),
    doc: item.doc || undefined,
    owner: item.owner || undefined,
    exported: item.visible,
    static: method ? item.params[0]?.name !== "self" : undefined,
    type: item.result || result?.ty,
    typeDefinition: result?.nominal.file ? result.nominal : undefined,
  };
}
