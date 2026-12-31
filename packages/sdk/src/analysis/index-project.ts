import type { Diagnostic, Span } from "../diagnostics.js";
import { declarations, key, section, type FileIndex } from "./declarations.js";
import type {
  Analysis,
  Binding,
  Definition,
  Import,
  Module,
  ReceiverMember,
  Reference,
} from "./model.js";
import type { Index, Inferred } from "./wire.js";

type Shared = {
  inferred: Map<string, Inferred>;
  locals: Map<string, Definition[]>;
  uses: Map<string, Reference[]>;
  bindings: Index["bindings"];
  markup: Index["markup"];
  members?: ReceiverMember[];
};

export type Projection = {
  analysis: Analysis;
  files: Map<string, FileIndex>;
  shared: Shared;
  rows: Index["rows"];
};

/** A delta is legal only after the checker has verified identical
 * bindings and ranges. Replace changed sheets, including documentation.
 * No projection holds the preceding revision or the source callback. */
export function indexProject(index: Index, previous?: Projection): Projection {
  if ((index.delta || index.reuse) && !previous)
    throw new Error("Missing previous editor snapshot");
  shareDeclarationSpans(index);
  const files = new Map(
    index.delta || index.reuse ? previous?.files : undefined,
  );
  const shared = index.delta
    ? previous!.shared
    : observations(index, files, previous?.shared);
  const retained = new Set(index.retained);
  for (const sheet of index.files)
    files.set(sheet.input.file, declarations(sheet, shared.inferred));
  const modules: Record<string, Module> = Object.create(null);
  const sources: Record<string, string> = Object.create(null);
  const exported: Record<string, Binding[]> = Object.create(null);
  const scopes = new Map<string, Span>();
  const definitions: Definition[] = [];
  const references: Reference[] = [];
  const imports: Import[] = [];
  for (const [file, unit] of files) {
    sources[file] = unit.source;
    if (!index.delta)
      for (const use of shared.uses.get(file) ?? []) references.push(use);
    if (!unit.module) continue;
    const locals = shared.locals.get(file);
    const prior = previous?.files.get(file);
    modules[file] =
      (index.delta && prior === unit) || retained.has(file)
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
  const rows = effectRows(index, previous?.rows);
  const prior = rows === previous?.rows ? previous.analysis : undefined;
  // When the retained rows were all inferred, only the incoming slice
  // can contain additions. Most edits need no second full row array.
  const additions =
    prior?.effectAdditions ??
    (previous?.analysis.effectAdditions.length ? rows : index.rows).filter(
      (row) => "written" in row,
    );
  const inferred =
    prior?.inferredEffects ??
    (additions.length ? rows.filter((row) => !("written" in row)) : rows);
  // Definitions are frozen through their modules. References and new
  // effect rows are frozen where they enter the cache. Only the new flat
  // arrays need freezing here, even on a project with many untouched files.
  const analysis = freeze({
    markup,
    modules,
    sources,
    definitions: Object.freeze(definitions),
    imports,
    exports: exported,
    diagnostics: index.diagnostics,
    references: index.delta
      ? previous!.analysis.references
      : Object.freeze(references),
    inferredEffects: Object.freeze(inferred),
    effectAdditions: Object.freeze(additions),
    members: shared.members,
  });
  return { analysis, files, shared, rows };
}

// Concrete functions usually arrive in declaration order. A mismatch
// just skips sharing. Generated functions and partial updates can have
// different orders or omit either side entirely.
function shareDeclarationSpans({ files, rows }: Index) {
  let cursor = 0;
  for (const sheet of files) {
    if (cursor === rows.length) break;
    const file = sheet.input.file;
    if (rows[cursor].span.file !== file) continue;
    for (const entry of sheet.declarations) {
      const row = rows[cursor];
      if (!row || row.span.file !== file) break;
      if (entry.kind !== "fn" || !sameSpan(entry.token, row.nameSpan)) continue;
      if (sameSpan(entry.span, row.span)) {
        entry.token = row.nameSpan;
        entry.span = row.span;
      }
      cursor++;
    }
    while (rows[cursor]?.span.file === file) cursor++;
  }
}

const sameSpan = (a: Span, b: Span) =>
  a.start === b.start && a.end === b.end && a.file === b.file;
const noEffects = Object.freeze([]);

function effectRows(index: Index, previous: Index["rows"] = []) {
  const { row_prefix: start = 0, row_suffix: suffix = 0 } = index;
  const end = previous.length - suffix;
  if (start < 0 || suffix < 0 || start > end)
    throw new Error("Invalid retained effect row range");
  if (index.delta || (start === end && !index.rows.length)) return previous;
  for (const row of index.rows)
    if (!row.effects.length) row.effects = noEffects;
  const rows = freeze(index.rows);
  if (!start && !suffix) return rows;
  // Copy the retained sections directly into the new snapshot. Avoid
  // two intermediate copies of a potentially large frozen array.
  const merged: Index["rows"] = new Array(start + rows.length + suffix);
  let cursor = 0;
  for (let i = 0; i < start; i++) merged[cursor++] = previous[i];
  for (const row of rows) merged[cursor++] = row;
  for (let i = end; i < previous.length; i++) merged[cursor++] = previous[i];
  return merged;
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
  previous?: Shared,
): Shared {
  const sources = new Map<string, string>();
  for (const [file, unit] of files) sources.set(file, unit.source);
  for (const sheet of index.files)
    sources.set(sheet.input.file, sheet.input.source);
  const definitions = index.locals.map(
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
    definitions.push({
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
  // Keep the compiler-proven unchanged files as immutable units. A later
  // edit can replace the outline while reusing just its local definitions.
  const locals = groupByFile(definitions);
  const uses = groupByFile(
    index.references.map(({ span, definition, generated, alias }) => ({
      ...(alias && { alias }),
      span,
      definition: generated ? { ...definition, generated } : definition,
    })),
  );
  // Checker visits are in dependency order. Navigation follows source order.
  for (const items of uses.values()) {
    items.sort(
      ({ span: a }, { span: b }) => a.start - b.start || a.end - b.end,
    );
    freeze(items);
  }
  const retained = index.retained ?? [];
  for (const file of retained) {
    const names = previous!.locals.get(file);
    if (names) locals.set(file, names);
  }
  for (const file of [...retained, ...(index.retained_references ?? [])]) {
    const references = previous!.uses.get(file);
    if (references) uses.set(file, references);
  }
  return {
    inferred: new Map(index.inferred.map((i) => [key(i.span), i])),
    locals,
    bindings: index.bindings,
    markup: index.markup,
    uses,
    members,
  };
}

function groupByFile<T extends { span: Span }>(items: T[]) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const file = item.span.file;
    const group = groups.get(file);
    if (group) group.push(item);
    else groups.set(file, [item]);
  }
  return groups;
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
