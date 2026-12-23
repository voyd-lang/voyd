import type { Attribute, Decl } from "../../parser/ast.js";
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
    if ("methods" in decl)
      for (const method of decl.methods) this.attributes(module, method, decl);
  }

  private attributes(module: BoundModule, decl: Decl, parent?: Decl): void {
    const seen = new Set<string>();
    for (const attr of decl.attrs) {
      if (seen.has(attr.name))
        fail(attr.span, "Duplicate attribute @" + attr.name);
      seen.add(attr.name);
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
        case "effect":
          if (decl.kind !== "trait")
            fail(attr.span, "@effect belongs on a trait", "effect");
          this.reserve(this.effects, hostId(module, attr), attr);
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
          this.reserve(this.operations, hostId(module, attr), attr);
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

  private reserve(seen: Set<string>, key: string, attr: Attribute) {
    if (seen.has(key))
      fail(attr.span, "Duplicate " + attr.name + " identity " + key, "effect");
    seen.add(key);
  }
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

function hostId(module: BoundModule, attr: Attribute): string {
  const id = attributeValue(attr, "id");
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
