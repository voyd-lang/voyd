import type { Diagnostic } from "@voyd-lang/compiler";
import type {
  DocumentationItem,
  DocumentationMember,
  DocumentationModel,
} from "../doc-generation/model.js";

/** Adapt the guest's uniform records to the SDK's optional JSON fields. */
export function documentationOf({
  entry,
  modules,
  diagnostics,
}: Documentation): {
  model: DocumentationModel;
  diagnostics: Diagnostic[];
} {
  return {
    diagnostics,
    model: {
      entryModule: entry,
      modules: modules.map(({ id, doc, items }) => ({
        id,
        documentation: doc || undefined,
        items: items.map(({ declaration, members }) => {
          const { name, kind, signature, doc } = declaration;
          if (kind === "mod")
            return {
              name,
              kind,
              signature,
              members: [],
              documentation: doc || undefined,
            };
          return {
            name,
            kind,
            ...details(declaration),
            members: members.map((member) => ({
              name: member.name,
              ...details(member),
            })),
          };
        }),
      })),
    },
  };
}

type Member = {
  kind: string;
  name: string;
  signature: string;
  doc: string;
  params: NonNullable<DocumentationMember["parameterDocs"]>;
};
export type Documentation = {
  diagnostics: Diagnostic[];
  entry: string;
  modules: {
    id: string;
    doc: string;
    items: {
      declaration: Member & { kind: DocumentationItem["kind"] };
      members: Member[];
    }[];
  }[];
};

function details({ kind, signature, doc, params }: Member) {
  return {
    signature,
    documentation: doc || undefined,
    parameterDocs: kind === "fn" ? params : undefined,
  };
}
