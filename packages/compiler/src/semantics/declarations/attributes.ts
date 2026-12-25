import type { Attribute, Decl, FnDecl, Named } from "../../parser/ast.js";
import { fail } from "../../source.js";
import type { Signature } from "../catalog.js";
import type { World } from "../check.js";
import { checkData } from "../data.js";
import type { BoundModule } from "../modules.js";
import { parameterType } from "../types.js";

export class HostIdentities {
  private readonly effects = new Set<string>();
  private readonly operations = new Set<string>();
  private readonly external = new Set<string>();

  register(module: BoundModule, decl: Decl) {
    this.attributes(module, decl);
    if (!("methods" in decl)) return;
    for (const method of decl.methods) {
      this.attributes(module, method, decl);
      const id = stableOperationId(decl, method);
      if (!id) continue;
      const source = method.attrs.find((a) => a.name === "operation") ?? {
        name: "operation",
        span: method.span,
      };
      this.reserve(this.operations, hostId(module, source, id), source);
    }
  }

  private attributes(module: BoundModule, decl: Decl, parent?: Decl): void {
    const seen = new Set<string>();
    for (const attr of decl.attrs) {
      const key = attr.name === "effect" ? "capability" : attr.name;
      if (seen.has(key)) fail(attr.span, "Duplicate attribute @" + attr.name);
      seen.add(key);
      switch (attr.name) {
        case "intrinsic":
          if (!module.trusted)
            fail(
              attr.span,
              "Raw intrinsics are reserved for the trusted standard library",
              "access",
            );
          break;
        case "external": {
          if (decl.kind !== "fn" || parent || decl.body)
            fail(
              attr.span,
              "An external must be a function declaration without a body",
            );
          if (decl.params.some((p) => p.mutable))
            fail(
              attr.span,
              "An external declaration cannot lend mutable storage to its adapter",
              "access",
            );
          if (decl.generics.length)
            fail(
              decl.generics[0]!.span,
              "An external adapter function must have one concrete signature",
            );
          if (decl.row?.open)
            fail(
              decl.row.span,
              "An external adapter must list its capabilities explicitly",
              "effect",
            );
          const id = attributeValue(attr, "id");
          if (!/^[^\s@]+@(?:0|[1-9]\d*)$/.test(id))
            fail(
              attr.span,
              "An external interface ID must include its major version, for example example:pkg/api@1",
            );
          this.reserve(this.external, id + "::" + decl.name, attr);
          break;
        }
        case "effect": // Compatibility with packages published before @capability.
        case "capability":
          if (decl.kind !== "trait")
            fail(attr.span, "@" + attr.name + " belongs on a trait", "effect");
          this.reserve(
            this.effects,
            hostId(module, attr, attributeValue(attr, "id")),
            attr,
          );
          break;
        case "operation":
          if (
            parent?.kind !== "trait" ||
            decl.kind !== "fn" ||
            decl.params[0]?.name !== "self"
          )
            fail(
              attr.span,
              "@operation requires an instance operation on a trait",
              "effect",
            );
          attributeValue(attr, "id");
          break;
        case "text":
        case "element":
          if (decl.kind !== "fn" || parent || !decl.body)
            fail(attr.span, "@" + attr.name + " requires a function body");
          if (attr.name === "element") attributeValue(attr, "name");
          else if (Object.keys(attr.args).length)
            fail(attr.span, "@text takes no arguments");
          break;
        default:
          fail(attr.span, "Unknown attribute @" + attr.name, "resolve");
      }
    }
  }

  private reserve(seen: Set<string>, key: string, attr: Named) {
    if (seen.has(key))
      fail(attr.span, "Duplicate " + attr.name + " identity " + key, "effect");
    seen.add(key);
  }
}

export const capabilityAttribute = (decl: Decl) =>
  decl.attrs.find((a) => a.name === "capability" || a.name === "effect");

/** Explicit absolute IDs survive renames. A leading dot is relative only on
 * @capability. Old @effect declarations retain their signature-derived IDs. */
export function stableOperationId(
  parent: Decl,
  method: FnDecl,
): string | undefined {
  if (parent.kind !== "trait" || method.params[0]?.name !== "self") return;
  const explicit = method.attrs.find((a) => a.name === "operation")?.args.id;
  const capability = capabilityAttribute(parent);
  if (capability?.name !== "capability") return explicit;
  const owner = capability.args.id;
  if (explicit !== undefined) {
    if (!explicit.startsWith(".")) return explicit;
    if (explicit === "." || explicit.startsWith(".."))
      fail(
        method.span,
        "Expected a relative operation name after '.'",
        "effect",
      );
    return owner + explicit;
  }
  if (
    !/^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(method.name) ||
    parent.methods.some(
      (other) => other !== method && other.name === method.name,
    )
  )
    return;
  return owner + "." + method.name;
}

/** The adapter ABI describes a concrete, nonrecursive DTO tree. Wait until
 * coherence has been established so custom representations are unambiguous. */
export function checkAdapter(world: World, sig: Signature): void {
  for (const p of sig.params)
    checkData(world, parameterType(p, world.types), "external", p.decl.span);
  checkData(world, sig.result!, "external", sig.decl.result!.span);
}

function attributeValue(attr: Attribute, key: string): string {
  const value = attr.args[key];
  if (!value || /\s/.test(value) || Object.keys(attr.args).length !== 1)
    fail(attr.span, "@" + attr.name + " requires a nonempty " + key);
  return value;
}

function hostId(module: BoundModule, attr: Named, id: string): string {
  if (!module.trusted && /^voyd\.(std|web)(\.|$)/.test(id))
    fail(
      attr.span,
      "The host identity " + id + " is reserved for a trusted module",
      "access",
    );
  if (/::|[<>()]/.test(id))
    fail(
      attr.span,
      "Host identities cannot contain compiler-generated path or signature delimiters",
      "effect",
    );
  return id;
}
