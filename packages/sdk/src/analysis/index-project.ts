import type { Diagnostic, Span } from "../diagnostics.js";
import { declarations, key, section, type FileIndex } from "./declarations.js";
import type {
  Analysis,
  Binding,
  Definition,
  Import,
  Module,
  ReceiverMember,
} from "./model.js";
import type { Index, Inferred } from "./wire.js";

type Shared = {
  inferred: Map<string, Inferred>;
  locals: Definition[];
  references: Index["references"];
  bindings: Index["bindings"];
  markup: Index["markup"];
  members?: ReceiverMember[];
};

export type Projection = {
  analysis: Analysis;
  files: Map<string, FileIndex>;
  shared: Shared;
};

/** A delta is legal only after the checker has verified identical
 * bindings and ranges. Replace changed sheets, including documentation.
 * No projection holds the preceding revision or the source callback. */
export function indexProject(index: Index, previous?: Projection): Projection {
  if ((index.delta || index.reuse) && !previous)
    throw new Error("Missing previous editor snapshot");
  const files = new Map(
    index.delta || index.reuse ? previous?.files : undefined,
  );
  const shared = index.delta ? previous!.shared : observations(index, files);
  for (const sheet of index.files)
    files.set(sheet.input.file, declarations(sheet, shared.inferred));
  const modules: Record<string, Module> = Object.create(null);
  const localsByFile = new Map<string, Definition[]>();
  for (const local of shared.locals) {
    const file = local.span.file;
    const locals = localsByFile.get(file);
    if (locals) locals.push(local);
    else localsByFile.set(file, [local]);
  }
  const sources: Record<string, string> = Object.create(null);
  const exported: Record<string, Binding[]> = Object.create(null);
  const scopes = new Map<string, Span>();
  const definitions: Definition[] = [];
  const imports: Import[] = [];
  for (const [file, unit] of files) {
    sources[file] = unit.source;
    if (!unit.module) continue;
    const locals = localsByFile.get(file);
    const prior = previous?.files.get(file);
    modules[file] =
      index.delta && prior === unit
        ? previous!.analysis.modules[file]!
        : locals?.length
          ? { ...unit.module, definitions: [...unit.definitions, ...locals] }
          : unit.module;
    for (const def of modules[file].definitions) definitions.push(def);
    for (const [name, span] of unit.scopes) scopes.set(name, span);
    for (const [name, items] of unit.exports) exported[name] = items;
  }
  const extended = new Set<string>();
  for (const item of shared.bindings) {
    const scope = scopes.get(item.scope);
    if (!scope) continue;
    const binding = {
      name: item.name,
      definition: item.definition,
      module: item.module || undefined,
    };
    if (item.visible) {
      if (!extended.has(item.scope)) {
        extended.add(item.scope);
        exported[item.scope] = [...(exported[item.scope] ?? [])];
      }
      exported[item.scope]!.push(binding);
    }
    if (modules[scope.file]?.prelude || !scope.file.startsWith("std::"))
      imports.push({ ...binding, scope });
  }
  const markup = shared.markup.flatMap(({ scope, name, definition }) => {
    const span = scopes.get(scope);
    return span ? [{ scope: span, name, definition }] : [];
  });
  const analysis = freeze({
    markup,
    modules,
    sources,
    definitions,
    imports,
    exports: exported,
    diagnostics: index.diagnostics,
    references: shared.references,
    inferredEffects: index.delta
      ? previous!.analysis.inferredEffects
      : index.rows.filter((row) => !("written" in row)),
    effectAdditions: index.delta
      ? previous!.analysis.effectAdditions
      : index.rows.filter((row) => "written" in row),
    members: shared.members,
  });
  return { analysis, files, shared };
}

export function missingSource(diagnostic: Diagnostic): Analysis {
  return freeze({
    sources: {},
    modules: {},
    definitions: [],
    references: [],
    inferredEffects: [],
    effectAdditions: [],
    imports: [],
    markup: [],
    exports: {},
    diagnostics: [diagnostic],
  });
}

function observations(
  index: Index,
  files: ReadonlyMap<string, FileIndex>,
): Shared {
  const sources = new Map<string, string>();
  for (const [file, unit] of files) sources.set(file, unit.source);
  for (const sheet of index.files)
    sources.set(sheet.input.file, sheet.input.source);
  const locals = index.locals.map(
    (local): Definition => ({
      kind: local.parameter ? "parameter" : "variable",
      name: local.name,
      span: local.span,
      scope: local.scope,
      type: local.ty,
      signature: (local.mutable ? "~" : "") + local.name + ": " + local.ty,
      typeDefinition: local.nominal.file ? local.nominal : undefined,
    }),
  );
  for (const field of index.fields) {
    const source = sources.get(field.span.file)!;
    locals.push({
      kind: "field",
      name: field.name,
      span: field.token,
      scope: field.scope,
      owner: section(source, field.scope),
      exported: true,
      doc: field.doc || undefined,
      type: field.ty,
      signature: section(source, field.span),
    });
  }
  const members = index.choices.matched
    ? index.choices.members.map((m) => ({
        name: m.name,
        kind: m.kind,
        type: m.ty || undefined,
        optional: m.kind === "field" ? m.optional : undefined,
        declaration: m.generated
          ? { ...m.declaration, generated: m.generated }
          : m.declaration.file
            ? m.declaration
            : undefined,
      }))
    : undefined;
  // Checker visits are in dependency order. Navigation follows source order.
  const order = new Map([...sources.keys()].map((file, i) => [file, i]));
  index.references.sort(
    ({ span: a }, { span: b }) =>
      order.get(a.file)! - order.get(b.file)! ||
      a.start - b.start ||
      a.end - b.end,
  );
  return {
    inferred: new Map(index.inferred.map((i) => [key(i.span), i])),
    locals,
    bindings: index.bindings,
    markup: index.markup,
    references: index.references.map(
      ({ span, definition, generated, alias }) => ({
        ...(alias && { alias }),
        span,
        definition: generated ? { ...definition, generated } : definition,
      }),
    ),
    members,
  };
}

// Mutable consumer data must never be able to poison a later result.
function freeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    if (Array.isArray(value)) for (const item of value) freeze(item);
    else for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
