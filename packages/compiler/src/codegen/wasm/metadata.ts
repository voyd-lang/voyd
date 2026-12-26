import type { Artifact, Site } from "../../semantics/codegen-view/index.js";
import { Kind, type Names } from "./contract.js";
import { MetadataImage } from "./metadata-image.js";

type TypeInfo = Artifact["types"][string];
type Field = NonNullable<TypeInfo["fields"]>[number];
type Signature = Artifact["functions"][string];

/** Link the reflection tables after the runtime has interned its own names.
 * Code references fixed accessors, so adding sites, types or strings only
 * affects the passive data segments. All keys share the artifact's tokens. */
export function metadata(
  r: Names,
  artifact: Artifact,
  relocatable = false,
): string {
  const image = new MetadataImage(relocatable);
  const token = (value?: string) => (value ? r.id(value) : 0);
  const tokens = (values?: string[]) => image.row(values?.map(token) ?? []);
  const targets = (site: Site, prefix = "") =>
    image.row(
      Object.entries(site.targets ?? {}).flatMap(([name, target]) =>
        name.startsWith(prefix)
          ? [token(name.slice(prefix.length)), token(target)]
          : [],
      ),
    );

  const sites = image.layout<Site>({
    siteType: (s) => token(s.type),
    siteReplyKind: (s) => replyKind(s.type) + 1, // zero means no single wire tag
    siteName: (s) => token(s.name),
    "meta.inputs": (s) => tokens(s.inputs),
    siteOperation: (s) => token(s.op),
    "meta.args": (s) => tokens(s.types),
    "meta.names": (s) => tokens(s.names),
    "meta.targets": (s) => targets(s),
    "meta.read": (s) => targets(s, "read:"),
    "meta.write": (s) => targets(s, "write:"),
    siteOp: (s) => token(s.operation?.id),
    siteLabel: (s) => token(s.operation?.label),
    siteMutable: (s) => Number(!!s.operation?.mutable),
    siteResume: (s) => Number(s.operation?.mode === "resume"),
  });
  const fields = image.layout<Field>({
    fieldName: (f) => token(f.name),
    fieldType: (f) => {
      // A host decoder may construct Some<T> for an optional field even
      // when no Voyd expression names that specialization.
      if (f.optional) token(`Some<${canonical(artifact.types, f.type)}>`);
      return token(f.type);
    },
    fieldOptional: (f) => Number(!!f.optional),
    fieldPrivate: (f) => Number(!!f.private),
  });
  const types = image.layout<TypeInfo, string>({
    typeName: (t) => token(t.name),
    typeKind: (t) => token(t.kind),
    "meta.typeArgs": (t) => tokens(t.args),
    "meta.fields": (t) => image.row(t.fields?.map(fields.encode) ?? []),
    "meta.variants": (_, id) =>
      image.row(specializations(artifact.types, id, token)),
    "meta.canonical": (t) => token(t.canonical),
    equality: (t) => token(t.equality),
    hash: (t) => token(t.hash),
    ...(relocatable ? { "meta.element": () => 0 } : {}),
  });
  const functions = image.layout<Signature, string>({
    result: (f) => token(f.result),
    "meta.params": (f) => tokens(f.params),
  });

  const siteTable = image.row(artifact.sites.map(sites.encode));
  const typeTable = image.index(artifact.types, token, types.encode);
  const functionTable = image.index(
    artifact.functions,
    token,
    functions.encode,
  );
  const string = token("String");
  const tupleIndices = image.sparse(
    r.strings.map((s) =>
      /^(0|[1-9]\d*)$/.test(s) && Number(s) <= 0x7fffffff ? Number(s) : 0,
    ),
  );
  return `
    ${image.emit(r.strings, string)}
    ${sites.accessors({ address: image.address(siteTable, 2) })}
    ${types.accessors({ address: image.address(typeTable, 3) })}
    ${functions.accessors({ address: image.address(functionTable, 4) })}
    ${fields.accessors("meta.fields")}
    ${element("siteInput", "meta.inputs")}
    ${element("siteArg", "meta.args")}
    ${element("siteField", "meta.names")}
    ${element("typeArg", "meta.typeArgs")}
    ${element("param", "meta.params")}
    ${count("siteCount", "meta.names")}
    ${count("fieldCount", "meta.fields")}
    (func $tupleIndex (param i32) (result i32)
      (call $meta.get ${image.address(tupleIndices, 5)} (local.get 0)))
    (func $siteTarget (param i32 i32) (result i32)
      (call $meta.find (call $meta.targets (local.get 0)) (local.get 1)))
    (func $projection (param i32 i32 i32) (result i32)
      (call $meta.find
        (if (result i32) (local.get 2)
          (then (call $meta.write (local.get 0)))
          (else (call $meta.read (local.get 0))))
        (local.get 1)))
    (func $canonical (param i32) (result i32) (local $id i32)
      (local.set $id (call $meta.canonical (local.get 0)))
      (select (local.get $id) (local.get 0) (local.get $id)))
    (func $variant (param i32 i32) (result i32) (local $id i32)
      (local.set $id
        (call $meta.find (call $meta.variants (local.get 0)) (local.get 1)))
      (select (local.get $id) (local.get 1) (local.get $id)))
  `;
}

// Only types with an unambiguous wire tag can be checked here. Structural
// values, unions and user-defined representations need the host's data plan.
function replyKind(type: string) {
  switch (type) {
    case "void":
      return Kind.Void;
    case "bool":
    case "i32":
    case "i64":
    case "f32":
    case "f64":
      return Kind.Scalar;
    case "String":
    case "Bytes":
      return Kind.Text;
    default:
      return -1;
  }
}

function canonical(types: Artifact["types"], id: string): string {
  return Object.hasOwn(types, id) ? (types[id].canonical ?? id) : id;
}

/** Library constructors know a base name such as Some. Preserve distinct
 * nominal identities, including in a union with two Some specializations.
 * Such an ambiguous result has no unique runtime type to infer. */
function specializations(
  types: Artifact["types"],
  id: string,
  token: (value: string) => number,
): number[] {
  const info = types[id];
  if (info.kind !== "union" && info.kind !== "object") return [];
  const candidates = info.variants ?? [id];
  const unique = new Map<string, number>();
  for (const candidate of candidates) {
    const actual = canonical(types, candidate);
    const start = actual.indexOf("<");
    if (start <= 0) continue;
    const name = actual.slice(0, start);
    unique.set(name, unique.has(name) ? 0 : token(actual));
  }
  return [...unique].flatMap(([name, type]) =>
    type ? [token(name), type] : [],
  );
}

function element(name: string, source: string) {
  return `(func $${name} (param i32 i32) (result i32)
    (call $meta.get (call $${source} (local.get 0)) (local.get 1)))`;
}

function count(name: string, source: string) {
  return `(func $${name} (param i32) (result i32)
    (call $meta.word (call $${source} (local.get 0))))`;
}
